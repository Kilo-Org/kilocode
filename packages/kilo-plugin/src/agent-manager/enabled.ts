import type { Context } from "@opencode/plugin/effect/plugin"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import type { Session } from "@opencode/schema/session"
import type { SessionID } from "@opencode/schema/session-id"
import { Effect } from "effect"

export const explicitStart = "Manage VS Code Agent Manager sessions and sections. Start sessions only when the user explicitly requests or confirms Agent Manager sessions or worktrees. Never edit `agent-manager.json` directly."
export const swarmDescription = "Coordinate separate branches or worktrees. Keep one compatible PR in the current checkout."

export function swarmWorktreesEnabled() {
  return process.env.KILO_AGENT_MANAGER_HOST === "1" && process.env.KILO_SWARM_WORKTREES === "1"
}

// The sidebar shares the server and Location with Agent Manager Local. Only the
// submitting surface can opt a session into coordination, never the directory.
export function managedRoot(session: Pick<Session.Info, "parentID" | "metadata">) {
  return !session.parentID && session.metadata?.[KiloGatewayRpc.PLATFORM_METADATA_KEY] === "agent-manager"
}

export function swarmSession(ctx: Context, sessionID: SessionID) {
  if (!swarmWorktreesEnabled()) return Effect.succeed(false)
  return ctx.session.get({ sessionID }).pipe(
    Effect.map(managedRoot),
    Effect.orElseSucceed(() => false),
  )
}
