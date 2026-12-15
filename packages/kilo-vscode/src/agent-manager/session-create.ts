import type { JsonValue, OpenCodeClient, SessionInfo } from "@opencode/client"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"

/** The session metadata the Gateway reads from the root session to attribute usage to the Agent Manager. */
export const PLATFORM_METADATA = { [KiloGatewayRpc.PLATFORM_METADATA_KEY]: "agent-manager" }

/** A conversation can be opened in both views. Switch only on submission, never on tab focus. */
export async function bindSurface(client: OpenCodeClient, sessionID: string, manager: boolean, cached?: Pick<SessionInfo, "metadata">) {
  const key = KiloGatewayRpc.PLATFORM_METADATA_KEY
  if (cached && (cached.metadata?.[key] === "agent-manager") === manager) return
  // An update replaces the metadata. Preserve the current sandbox settings and worker links.
  const session = await client.session.get({ sessionID })
  if ((session.metadata?.[key] === "agent-manager") === manager) return
  await client.session.update({ sessionID, metadata: { ...session.metadata, [key]: manager ? "agent-manager" : "vscode" } })
}

/**
 * Build the `session.create` request body for a new Agent Manager session, in either a worktree or the caller's
 * directory. The platform marker tells the server which surface owns the session.
 */
export function sessionCreateBody(input: {
  directory: string
  title?: string
  metadata?: Record<string, JsonValue>
  agent?: string
  model?: { providerID: string; modelID: string; variant?: string }
}) {
  return {
    location: { directory: input.directory },
    ...(input.title ? { title: input.title } : {}),
    metadata: { ...input.metadata, ...PLATFORM_METADATA },
    ...(input.agent ? { agent: input.agent } : {}),
    ...(input.model
      ? {
          model: {
            id: input.model.modelID,
            providerID: input.model.providerID,
            ...(input.model.variant ? { variant: input.model.variant } : {}),
          },
        }
      : {}),
  }
}
