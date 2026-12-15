import type { Context } from "@opencode/plugin/effect/plugin"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import type { SessionID } from "@opencode/schema/session-id"
import { Effect } from "effect"

export const explicitStart = "Manage VS Code Agent Manager sessions and sections. Start sessions only when the user explicitly requests or confirms Agent Manager sessions or worktrees. Never edit `agent-manager.json` directly."
export const swarmDescription = "Use before implementing new work as one or more pull requests, splitting work across branches, or making independent changes in parallel. Coordinate Agent Manager worktrees with or without PRs."

export function swarmWorktreesEnabled() {
  return process.env.KILO_AGENT_MANAGER_HOST === "1" && process.env.KILO_SWARM_WORKTREES === "1"
}

// The sidebar shares the server and Location with Agent Manager Local. Only the
// submitting surface can opt a session into coordination, never the directory.
export function swarmSession(ctx: Context, sessionID: SessionID) {
  if (!swarmWorktreesEnabled()) return Effect.succeed(false)
  return ctx.session.get({ sessionID }).pipe(
    Effect.map((session) => !session.parentID && session.metadata?.[KiloGatewayRpc.PLATFORM_METADATA_KEY] === "agent-manager"),
    Effect.orElseSucceed(() => false),
  )
}
