import type { JsonValue, OpenCodeClient } from "@opencode/client"
import type { WorktreeStateManager } from "./WorktreeStateManager"
import { coordinationRoot } from "./coordination/links"

export const WORKER_GUIDANCE =
  "Put the result or blocker, PR link and checks in your final response. Agent Manager notifies the parent about outcomes, pending user input and PR changes. Use the board only for information that changes another agent's work, never to report completion or PR status. Do not poll, watch CI or merge."

// Synthetic input still reaches the model in the user role. Use the harness's
// background-result convention and keep untrusted text inside the host's envelope.
export function agentResult(kind: "reply" | "update" | "request", text: string) {
  const body = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  return `<background-result kind="agent-manager" event="${kind}">\n${body}\n</background-result>`
}

/** A worktree start has no target yet. Subsequent requests and replies must follow the same owned links. */
export async function epicSender(
  client: OpenCodeClient,
  state: WorktreeStateManager | undefined,
  from: string,
  to?: string,
) {
  if (!state || from === to) return
  const sessionID = coordinationRoot(state, from)
  if (!sessionID || (to && coordinationRoot(state, to) !== sessionID)) return
  const lead =
    from === sessionID || to === sessionID
      ? await client.session.get({ sessionID }).catch(() => undefined)
      : undefined
  const label = (id: string) => {
    if (id === sessionID) return lead?.title
    const wid = state.getSession(id)?.worktreeId
    const worktree = wid && state.getWorktree(wid)
    return worktree ? worktree.label || worktree.branch : undefined
  }
  return { from, fromLabel: label(from), toLabel: to && label(to) }
}

export type EpicSender = { from: string; fromLabel?: string; toLabel?: string }

export function agentMessage(sender: EpicSender | undefined, from: string, to: string, body: string): {
  description?: string
  metadata: Record<string, JsonValue>
} {
  // Independent sessions get sender attribution, but no Swarm membership or group labels.
  if (!sender) return { description: body, metadata: { source: "agent-manager", sourceSessionID: from, targetSessionID: to } }
  return {
    metadata: {
      source: "agent-manager",
      "kilo.epicMessages": [{
        from, to, body, event: false,
        ...(sender.fromLabel && { fromLabel: sender.fromLabel }),
        ...(sender.toLabel && { toLabel: sender.toLabel }),
      }],
    },
  }
}
