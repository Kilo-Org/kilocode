import { afterEach, describe, expect, it } from "bun:test"
import { onSidebarSession, setSidebarSession, sidebarSession } from "../src/browser-tab/sidebar-session"

afterEach(() => setSidebarSession(undefined))

describe("sidebar session", () => {
  it("tells a listener when the chat shows another session, and not when it reports the same one again", () => {
    const seen: (string | undefined)[] = []
    const stop = onSidebarSession(() => seen.push(sidebarSession()))

    setSidebarSession("ses_a")
    setSidebarSession("ses_a")
    setSidebarSession("ses_b")
    setSidebarSession(undefined)
    stop()
    setSidebarSession("ses_c")

    expect(seen).toEqual(["ses_a", "ses_b", undefined])
  })
})
