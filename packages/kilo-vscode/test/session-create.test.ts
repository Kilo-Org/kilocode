import { describe, expect, it } from "bun:test"
import type { OpenCodeClient, SessionInfo } from "@opencode/client"
import { KiloAgentManagerRpc } from "@opencode/schema/kilocode/agent-manager"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { bindSurface, PLATFORM_METADATA, sessionCreateBody } from "../src/agent-manager/session-create"

describe("sessionCreateBody", () => {
  // The Gateway reads this key from the root session to send `X-KILOCODE-FEATURE: agent-manager`.
  it("marks the session with the platform key the Gateway reads", () => {
    const body = sessionCreateBody({ directory: "/repo", metadata: { kind: "worktree" } })

    expect(body.metadata).toMatchObject({ kind: "worktree" })
    expect(body.metadata[KiloGatewayRpc.PLATFORM_METADATA_KEY]).toBe("agent-manager")
  })
})

it("switches between Local and sidebar without overwriting newer metadata", async () => {
  const cached = { metadata: PLATFORM_METADATA }
  const links = { [KiloAgentManagerRpc.SCRATCHPAD_METADATA_KEY]: "ses_parent", "kilocode.sandbox": { enabled: true } }
  const current = { metadata: { ...links, ...PLATFORM_METADATA } }
  const session = {
    get: async () => current,
    update: async (input: Pick<SessionInfo, "metadata">) => Object.assign(current, input),
  }
  const client = { session } as unknown as OpenCodeClient
  await bindSurface(client, "ses_shared", false, cached)
  expect(current.metadata).toEqual({ ...links, [KiloGatewayRpc.PLATFORM_METADATA_KEY]: "vscode" })
  await bindSurface(client, "ses_shared", true, current)
  expect(current.metadata).toEqual({ ...links, ...PLATFORM_METADATA })
})
