// Pure presence tracker shared by the VS Code recap hook and extension unit tests.

/**
 * Reports when a session comes on screen (session switch, tab/panel visibility, OS window focus) and when it leaves.
 * Regaining webview focus while the session stays visible (e.g. clicking back from a code file) also reports a return.
 * The server decides from its last-seen time whether a return deserves a recap.
 */
export function createPresenceTracker(input: {
  onReturn: (sessionID: string) => void
  onLeave: (sessionID: string) => void
}) {
  let current: string | undefined
  let focused = false

  return {
    update(nextSession: string | undefined, nextVisible: boolean, nextFocused = nextVisible) {
      const next = nextVisible ? nextSession : undefined
      const regained = next !== undefined && next === current && nextFocused && !focused
      focused = next !== undefined && nextFocused
      if (next === current) {
        if (regained) input.onReturn(next)
        return
      }
      if (current) input.onLeave(current)
      current = next
      if (next) input.onReturn(next)
    },
    /** The session currently on screen, if any. */
    present: () => current,
  }
}
