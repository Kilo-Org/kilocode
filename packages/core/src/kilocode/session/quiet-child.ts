export * as KiloQuietChild from "./quiet-child.js"

import { SessionID } from "@opencode/schema/session-id"

export const QUIET_SESSION_PREFIX = "ses_kilo_quiet_"

const quiet = new Set<string>()

/**
 * Creates a durable SessionID for a harness-coordinated child session so core's automatic sub-agent
 * completion hook suppresses parent wakes even across wait timeouts, interruptions, or server restarts.
 */
export function createSessionID(): SessionID {
  return SessionID.make(`${QUIET_SESSION_PREFIX}${SessionID.create().slice(4)}`)
}

/**
 * Mark a child session as harness-coordinated so core's automatic sub-agent completion hook does not wake
 * its parent LLM mid-wave while keeping `parentID` intact for sidebar family tracking and subagent views.
 */
export function mark(sessionID: string): void {
  quiet.add(sessionID)
}

export function unmark(sessionID: string): void {
  quiet.delete(sessionID)
}

export function isQuiet(sessionID: string): boolean {
  return sessionID.startsWith(QUIET_SESSION_PREFIX) || quiet.has(sessionID)
}
