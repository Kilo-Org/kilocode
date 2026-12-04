// Pure away/return presence tracker shared by the VS Code recap hook and extension unit tests.

function elapsedSince(since: number | undefined, current: number) {
  return since === undefined ? undefined : Math.max(0, current - since)
}

interface SignalState {
  active: boolean
  since: number | undefined
}

function advance(state: SignalState, next: boolean, current: number) {
  if (state.active === next) return undefined
  if (!next) {
    state.active = false
    state.since = current
    return undefined
  }
  const elapsed = elapsedSince(state.since, current)
  state.active = true
  state.since = undefined
  return elapsed
}

/**
 * Tracks away/return intervals across session switches, tab/panel visibility, OS window focus,
 * and webview focus/blur (e.g. leaving a visible sidebar to edit a code file and clicking back later).
 */
export function createPresenceTracker(input: {
  now?: () => number
  onReturn: (sessionID: string, awayMs: number | undefined) => void
}) {
  const now = input.now ?? Date.now
  const hiddenAt = new Map<string, number>()
  const visible: SignalState = { active: false, since: undefined }
  const focused: SignalState = { active: false, since: undefined }
  let currentSession: string | undefined
  let reportedSession: string | undefined

  const takeHidden = (sessionID: string, current: number) => {
    const previous = hiddenAt.get(sessionID)
    hiddenAt.delete(sessionID)
    return elapsedSince(previous, current)
  }

  return {
    update(nextSession: string | undefined, nextVisible: boolean, nextFocused = nextVisible) {
      const current = now()
      const switched = currentSession !== nextSession
      if (switched && currentSession) hiddenAt.set(currentSession, current)
      currentSession = nextSession

      const visibleElapsed = advance(visible, nextVisible, current)
      const blurElapsed = advance(focused, nextVisible && nextFocused, current)
      if (!nextSession || !nextVisible) return
      if (switched || reportedSession !== nextSession) {
        reportedSession = nextSession
        input.onReturn(nextSession, takeHidden(nextSession, current))
        return
      }
      const returned = visibleElapsed ?? blurElapsed
      if (returned !== undefined) input.onReturn(nextSession, returned)
    },
  }
}
