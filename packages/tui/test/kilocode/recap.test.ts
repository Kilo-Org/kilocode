import { describe, expect, test } from "bun:test"
import type { KiloRecapRpc } from "@opencode/schema/kilocode/recap"
import { createPresenceTracker, createRecapStore, SEEN_INTERVAL_MS } from "../../src/kilocode/recap"

const ready = (sessionID: string, text: string): KiloRecapRpc.State => ({
  sessionID: sessionID as KiloRecapRpc.State["sessionID"],
  status: "ready",
  text,
  cursorMessageID: "msg_1",
  source: "auto",
  updatedAt: 1000,
})

function presence() {
  const clock = { now: 1_000 }
  const events: string[] = []
  const tracker = createPresenceTracker({
    now: () => clock.now,
    onReturn: (sessionID) => events.push(`return ${sessionID}`),
    onLeave: (sessionID) => events.push(`leave ${sessionID}`),
    onSeen: (sessionID) => events.push(`seen ${sessionID}`),
  })
  return { clock, events, tracker }
}

describe("TUI recap tracker and store", () => {
  test("reports returns, leaves, and last-seen refreshes with terminal focus reporting", () => {
    const { clock, events, tracker } = presence()

    tracker.setSession("ses_1")
    expect(events).toEqual(["return ses_1"])

    // Blurring marks the session seen; refocusing is a return the server judges by last-seen time.
    tracker.onBlur()
    clock.now = 210_000
    tracker.tick()
    tracker.onFocus()
    expect(events).toEqual(["return ses_1", "seen ses_1", "return ses_1"])

    // While focused, each tick refreshes last-seen.
    tracker.tick()
    expect(events.at(-1)).toBe("seen ses_1")

    // Switching sessions leaves the previous one and returns to the next.
    tracker.setSession("ses_2")
    expect(events.slice(-2)).toEqual(["leave ses_1", "return ses_2"])
    tracker.setSession(undefined)
    expect(events.at(-1)).toBe("leave ses_2")
  })

  test("falls back to keypresses only when terminal focus events were never observed", () => {
    const { clock, events, tracker } = presence()

    tracker.setSession("ses_1")
    // Without focus reporting a tick cannot tell whether the session is on screen.
    tracker.tick()
    expect(events).toEqual(["return ses_1"])

    clock.now = 200_000
    tracker.onKeypress()
    expect(events.at(-1)).toBe("return ses_1")

    // Ordinary typing refreshes last-seen at most once per interval and never sends a check per keystroke.
    clock.now = 203_000
    tracker.onKeypress()
    expect(events).toHaveLength(2)
    for (const at of [220_000, 240_000, 200_000 + SEEN_INTERVAL_MS]) {
      clock.now = at
      tracker.onKeypress()
    }
    expect(events.at(-1)).toBe("seen ses_1")
    expect(events).toHaveLength(3)

    // Once blur/focus is seen, keypresses no longer stand in for presence.
    tracker.onBlur()
    tracker.onFocus()
    const count = events.length
    clock.now = 900_000
    tracker.onKeypress()
    expect(events).toHaveLength(count)
  })

  test("shows an automatic recap only for the return that checked it", async () => {
    let saved: KiloRecapRpc.State | null = ready("ses_1", "Saved recap")
    let checked: KiloRecapRpc.State | null = null
    const store = createRecapStore({
      stored: () => "/repo",
      get: async () => saved,
      check: async () => checked,
      dismiss: async () => undefined,
    })

    // Reopening a session does not bring back a saved automatic recap.
    await store.load("ses_1")
    expect(store.get("ses_1")).toBeUndefined()

    // A check that finds the session out of sight long enough shows it.
    checked = ready("ses_1", "Away recap")
    await store.check("ses_1")
    expect(store.get("ses_1")?.text).toBe("Away recap")

    // Later reads and updates refresh the shown recap.
    saved = ready("ses_1", "Refreshed recap")
    await store.load("ses_1")
    expect(store.get("ses_1")?.text).toBe("Refreshed recap")

    // Leaving the session forgets it; an update for a session not being checked does not resurrect it.
    store.forget("ses_1")
    expect(store.get("ses_1")).toBeUndefined()
    store.set("ses_1", ready("ses_1", "Late update"))
    expect(store.get("ses_1")).toBeUndefined()

    // Manual recaps are not tied to a return.
    store.set("ses_1", { ...ready("ses_1", "Manual recap"), source: "manual" })
    store.forget("ses_1")
    expect(store.get("ses_1")?.text).toBe("Manual recap")
  })

  test("adopts an SSE recap while a check for that session is running", async () => {
    let release: ((value: KiloRecapRpc.State | null) => void) | undefined
    const store = createRecapStore({
      stored: () => "/repo",
      get: async () => null,
      check: () =>
        new Promise((resolve) => {
          release = resolve
        }),
      dismiss: async () => undefined,
    })

    const checking = store.check("ses_1")
    store.set("ses_1", ready("ses_1", "Generated while checking"))
    expect(store.get("ses_1")?.text).toBe("Generated while checking")
    release?.(null)
    await checking
    expect(store.get("ses_1")?.text).toBe("Generated while checking")
  })

  test("a check that finishes after the user left does not show its recap", async () => {
    let release: ((value: KiloRecapRpc.State | null) => void) | undefined
    const store = createRecapStore({
      stored: () => "/repo",
      get: async () => null,
      check: () =>
        new Promise((resolve) => {
          release = resolve
        }),
      dismiss: async () => undefined,
    })

    const checking = store.check("ses_1")
    store.forget("ses_1")
    release?.(ready("ses_1", "Late check result"))
    await checking
    expect(store.get("ses_1")).toBeUndefined()
    // An SSE update after leaving is not adopted either.
    store.set("ses_1", ready("ses_1", "Late SSE recap"))
    expect(store.get("ses_1")).toBeUndefined()
  })

  test("a stale check cannot clear a newer check's marker", async () => {
    const releases: Array<(value: KiloRecapRpc.State | null) => void> = []
    const store = createRecapStore({
      stored: () => "/repo",
      get: async () => null,
      check: () =>
        new Promise((resolve) => {
          releases.push(resolve)
        }),
      dismiss: async () => undefined,
    })

    const stale = store.check("ses_1")
    store.forget("ses_1")
    const current = store.check("ses_1")
    releases[0]?.(null)
    await stale

    // The newer check is still running, so an SSE recap for it is still adopted.
    store.set("ses_1", ready("ses_1", "During the newer check"))
    expect(store.get("ses_1")?.text).toBe("During the newer check")
    releases[1]?.(null)
    await current
  })

  test("guards stale loads against newer SSE updates and optimistically dismisses", async () => {
    let resolveLoad: ((value: KiloRecapRpc.State | null) => void) | undefined
    const dismissed: string[] = []
    const store = createRecapStore({
      stored: () => "/repo",
      get: () =>
        new Promise((resolve) => {
          resolveLoad = resolve
        }),
      check: async () => null,
      dismiss: async (id) => {
        dismissed.push(id)
      },
    })

    const manual = (text: string): KiloRecapRpc.State => ({ ...ready("ses_1", text), source: "manual" })
    const loading = store.load("ses_1")
    store.set("ses_1", manual("Fresh SSE recap"))
    resolveLoad?.(manual("Stale initial load"))
    await loading
    expect(store.get("ses_1")?.text).toBe("Fresh SSE recap")

    const reloading = store.load("ses_1")
    await store.dismiss("ses_1")
    resolveLoad?.(manual("Previously saved recap"))
    await reloading
    expect(store.get("ses_1")).toBeUndefined()
    expect(dismissed).toEqual(["ses_1"])
  })
})
