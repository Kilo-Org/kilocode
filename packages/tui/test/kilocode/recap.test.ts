import { describe, expect, test } from "bun:test"
import type { KiloRecapRpc } from "@opencode/schema/kilocode/recap"
import { createAwayTracker, createRecapStore } from "../../src/kilocode/recap"

const ready = (sessionID: string, text: string): KiloRecapRpc.State => ({
  sessionID: sessionID as KiloRecapRpc.State["sessionID"],
  status: "ready",
  text,
  cursorMessageID: "msg_1",
  source: "auto",
  updatedAt: 1000,
})

describe("TUI recap tracker and store", () => {
  test("tracks terminal blur/focus elapsed duration and tab switches", () => {
    let clock = 1_000
    const events: Array<{ sessionID: string; awayMs: number | undefined }> = []
    const tracker = createAwayTracker({
      now: () => clock,
      onReturn: (sessionID, awayMs) => events.push({ sessionID, awayMs }),
    })

    // Opening a session passes undefined awayMs so the server can check elapsed session idle time.
    tracker.setSession("ses_1")
    expect(events).toEqual([{ sessionID: "ses_1", awayMs: undefined }])

    // Blurring and refocusing reports elapsed away time.
    clock = 10_000
    tracker.onBlur()
    clock = 210_000
    tracker.onFocus()
    expect(events).toEqual([
      { sessionID: "ses_1", awayMs: undefined },
      { sessionID: "ses_1", awayMs: 200_000 },
    ])

    // Switching away to another session and returning reports per-session hidden duration.
    clock = 220_000
    tracker.setSession("ses_2")
    clock = 450_000
    tracker.setSession("ses_1")
    expect(events.at(-1)).toEqual({ sessionID: "ses_1", awayMs: 230_000 })
  })

  test("falls back to keypress idle only when terminal focus events were never observed", () => {
    let clock = 1_000
    const events: Array<{ sessionID: string; awayMs: number | undefined }> = []
    const tracker = createAwayTracker({
      now: () => clock,
      onReturn: (sessionID, awayMs) => events.push({ sessionID, awayMs }),
    })

    tracker.setSession("ses_1")
    clock = 200_000
    tracker.onKeypress()
    expect(events.at(-1)).toEqual({ sessionID: "ses_1", awayMs: 199_000 })

    // Ordinary typing gaps do not send a check per keystroke.
    clock = 203_000
    tracker.onKeypress()
    expect(events).toHaveLength(2)
    clock = 206_000
    tracker.onKeypress()
    expect(events).toHaveLength(2)

    // Once blur/focus is seen, keypress no longer emits idle returns.
    tracker.onBlur()
    tracker.onFocus()
    const count = events.length
    clock = 500_000
    tracker.onKeypress()
    expect(events).toHaveLength(count)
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

    const loading = store.load("ses_1")
    store.set("ses_1", ready("ses_1", "Fresh SSE recap"))
    resolveLoad?.(ready("ses_1", "Stale initial load"))
    await loading
    expect(store.get("ses_1")?.text).toBe("Fresh SSE recap")

    const reloading = store.load("ses_1")
    await store.dismiss("ses_1")
    resolveLoad?.(ready("ses_1", "Previously saved recap"))
    await reloading
    expect(store.get("ses_1")).toBeUndefined()
    expect(dismissed).toEqual(["ses_1"])
  })
})
