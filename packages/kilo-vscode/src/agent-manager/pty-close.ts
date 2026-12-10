/**
 * The close contract between the PTY relay and the terminal tab.
 *
 * The relay owns every reason the tab sees: it reports a gone PTY itself and
 * rewrites the server's 4404 close, so the tab never parses the server's
 * wording. Only a gone PTY proves the shell is not coming back; a connection
 * failure or an unknown tab must not start a replacement.
 */

/** The PTY behind the tab is gone. */
export const PTY_EXITED = "session exited"

/** The relay has no PTY for this tab, so a restart cannot help. */
export const TERMINAL_UNAVAILABLE = "Terminal is not available"

/** The relay's close code for both of the reasons above. */
export const PTY_GONE = 4404

export interface CloseEvent {
  code: number
  reason: string
}

export type CloseAction = "retry" | "restart" | "ended" | "endedRestartable"

/** A clean end of an open stream, or a relay report that the PTY is gone. */
export function shellEnded(event: CloseEvent, opened: boolean) {
  if (event.code === PTY_GONE) return event.reason === PTY_EXITED
  return event.code === 1000 && opened && !event.reason
}

/**
 * What the tab does with a close. `restart` consumes `armed`, so a shell that
 * exits again right after its replacement falls back to the type-to-restart
 * prompt instead of spawning in a loop.
 */
export function closeAction(input: {
  event: CloseEvent
  opened: boolean
  attached: boolean
  restartable: boolean
  armed: boolean
}): CloseAction {
  if (shellEnded(input.event, input.opened)) {
    if (!input.restartable) return "ended"
    return input.armed ? "restart" : "endedRestartable"
  }
  if (!input.opened && !input.attached) return "retry"
  return input.restartable ? "endedRestartable" : "ended"
}

/** Terminal-generated replies while closed are not a request to recover a shell. */
export function recoversOnInput(input: { disconnected: boolean; reply: boolean }) {
  return input.disconnected && !input.reply
}
