export * as KiloQuietChild from "./quiet-child.js"

const quiet = new Set<string>()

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
  return quiet.has(sessionID)
}
