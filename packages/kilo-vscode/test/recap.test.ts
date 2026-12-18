import { describe, expect, test } from "bun:test"
import { createPresenceTracker } from "../webview-ui/src/v2/recap-tracker"

function presence() {
  const events: string[] = []
  const tracker = createPresenceTracker({
    onReturn: (sessionID) => events.push(`return ${sessionID}`),
    onLeave: (sessionID) => events.push(`leave ${sessionID}`),
  })
  return { events, tracker }
}

describe("VS Code recap presence tracker", () => {
  test("reports returns and leaves across visibility, OS window focus, and session switches", () => {
    const { events, tracker } = presence()

    tracker.update("ses_a", true)
    expect(events).toEqual(["return ses_a"])
    expect(tracker.present()).toBe("ses_a")

    // Losing OS window focus or hiding the view leaves the session; coming back is a return.
    tracker.update("ses_a", false)
    expect(tracker.present()).toBeUndefined()
    tracker.update("ses_a", true)
    expect(events).toEqual(["return ses_a", "leave ses_a", "return ses_a"])

    // Switching sessions leaves the previous one and returns to the next.
    tracker.update("ses_b", true)
    expect(events.slice(-2)).toEqual(["leave ses_a", "return ses_b"])

    // Repeated updates without a change report nothing.
    const count = events.length
    tracker.update("ses_b", true)
    expect(events).toHaveLength(count)
  })

  test("does not report a hidden session", () => {
    const { events, tracker } = presence()

    tracker.update("ses_a", false)
    expect(events).toHaveLength(0)
    tracker.update("ses_a", true)
    expect(events).toEqual(["return ses_a"])
  })

  test("a visible sidebar regaining webview focus is a return without leaving", () => {
    const { events, tracker } = presence()

    tracker.update("ses_a", true, true)
    // Sidebar stays visible (and on screen) while the user edits a code file in the main editor.
    tracker.update("ses_a", true, false)
    expect(tracker.present()).toBe("ses_a")
    tracker.update("ses_a", true, true)
    expect(events).toEqual(["return ses_a", "return ses_a"])
  })
})
