import { describe, expect, test } from "bun:test"
import { createPresenceTracker } from "../webview-ui/src/v2/recap-tracker"

describe("VS Code recap presence tracker", () => {
  test("triggers on initial visible session, OS window blur/focus, and tab switching", () => {
    let clock = 1_000
    const calls: Array<{ sessionID: string; awayMs: number | undefined }> = []
    const tracker = createPresenceTracker({
      now: () => clock,
      onReturn: (sessionID, awayMs) => calls.push({ sessionID, awayMs }),
    })

    // Initial open while visible lets the server check session idle time.
    tracker.update("ses_a", true)
    expect(calls).toEqual([{ sessionID: "ses_a", awayMs: undefined }])

    // Losing OS window focus or hiding the view starts the away timer; returning reports elapsed ms.
    clock = 5_000
    tracker.update("ses_a", false)
    expect(calls).toHaveLength(1)
    clock = 205_000
    tracker.update("ses_a", true)
    expect(calls.at(-1)).toEqual({ sessionID: "ses_a", awayMs: 200_000 })

    // Switching to another session tab and returning later reports elapsed duration for ses_a.
    clock = 210_000
    tracker.update("ses_b", true)
    expect(calls.at(-1)).toEqual({ sessionID: "ses_b", awayMs: undefined })
    clock = 450_000
    tracker.update("ses_a", true)
    expect(calls.at(-1)).toEqual({ sessionID: "ses_a", awayMs: 240_000 })
  })

  test("does not fire while hidden and fires once visible again", () => {
    let clock = 1_000
    const calls: Array<{ sessionID: string; awayMs: number | undefined }> = []
    const tracker = createPresenceTracker({
      now: () => clock,
      onReturn: (sessionID, awayMs) => calls.push({ sessionID, awayMs }),
    })

    tracker.update("ses_a", false)
    expect(calls).toHaveLength(0)

    clock = 200_000
    tracker.update("ses_a", true)
    expect(calls).toEqual([{ sessionID: "ses_a", awayMs: undefined }])

    // Now that it was present, leaving and coming back tracks away duration.
    clock = 205_000
    tracker.update("ses_a", false)
    clock = 405_000
    tracker.update("ses_a", true)
    expect(calls).toEqual([
      { sessionID: "ses_a", awayMs: undefined },
      { sessionID: "ses_a", awayMs: 200_000 },
    ])
  })

  test("triggers when a visible sidebar loses webview focus to an editor and later regains focus", () => {
    let clock = 1_000
    const calls: Array<{ sessionID: string; awayMs: number | undefined }> = []
    const tracker = createPresenceTracker({
      now: () => clock,
      onReturn: (sessionID, awayMs) => calls.push({ sessionID, awayMs }),
    })

    tracker.update("ses_a", true, true)
    clock = 10_000
    // Sidebar stays visible while user edits a code file in the main editor.
    tracker.update("ses_a", true, false)
    clock = 250_000
    // User clicks back into the Kilo chat sidebar 4 minutes later.
    tracker.update("ses_a", true, true)
    expect(calls).toEqual([
      { sessionID: "ses_a", awayMs: undefined },
      { sessionID: "ses_a", awayMs: 240_000 },
    ])
  })
})
