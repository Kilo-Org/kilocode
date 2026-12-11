export * as KiloQuietChild from "./quiet-child.js"

import { SessionID } from "@opencode/schema/session-id"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import type { LayerNode } from "@opencode/util/effect/layer-node"
import { Layer } from "effect"
import { SubagentReport } from "../../session/execution/subagent-report.js"

export const QUIET_SESSION_PREFIX = "ses_kilo_quiet_"

/**
 * Creates a durable SessionID for a harness-coordinated child session so core's automatic sub-agent
 * completion hook suppresses parent wakes even across wait timeouts, interruptions, or server restarts.
 */
export function createSessionID(): SessionID {
  return SessionID.make(`${QUIET_SESSION_PREFIX}${SessionID.create().slice(4)}`)
}

export function isQuiet(sessionID: string): boolean {
  return sessionID.startsWith(QUIET_SESSION_PREFIX)
}

export const override: LayerNode.Replacement = SubagentReport.policyNode.replace(
  makeGlobalNode({
    service: SubagentReport.Policy,
    deps: [],
    layer: Layer.succeed(SubagentReport.Policy, { isQuiet }),
  }),
)
