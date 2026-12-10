/**
 * The close contract between the PTY relay and the terminal tab.
 *
 * The relay owns every reason the tab sees: it reports a gone PTY itself and
 * rewrites the server's 4404 close, so the tab never parses the server's
 * wording. A clean socket close can also follow teardown or detachment, so
 * a reconnect must confirm that the PTY is gone before offering a new shell.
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

export function shellEnded(event: CloseEvent) {
  return event.code === PTY_GONE && event.reason === PTY_EXITED
}
