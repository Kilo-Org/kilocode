import { describe, expect, it } from "bun:test"
import { closeAction, PTY_EXITED, PTY_GONE, recoversOnInput, shellEnded, TERMINAL_UNAVAILABLE } from "../src/agent-manager/pty-close"

function action(event: { code: number; reason: string }, overrides: Partial<Parameters<typeof closeAction>[0]> = {}) {
  return closeAction({ event, opened: true, attached: true, restartable: true, armed: true, ...overrides })
}

describe("pty close contract", () => {
  it("only treats a clean stream end or a gone PTY as the shell ending", () => {
    expect(shellEnded({ code: 1000, reason: "" }, true)).toBe(true)
    expect(shellEnded({ code: PTY_GONE, reason: PTY_EXITED }, false)).toBe(true)
    expect(shellEnded({ code: 1000, reason: "closed" }, false)).toBe(false)
    expect(shellEnded({ code: PTY_GONE, reason: TERMINAL_UNAVAILABLE }, false)).toBe(false)
    expect(shellEnded({ code: 4404, reason: "session not found" }, false)).toBe(false)
    expect(shellEnded({ code: 1006, reason: "" }, true)).toBe(false)
    expect(shellEnded({ code: 4500, reason: "" }, true)).toBe(false)
  })

  it("restarts a restartable shell once, then asks for a keystroke instead of looping", () => {
    const exited = { code: 1000, reason: "" }
    expect(action(exited)).toBe("restart")
    expect(action(exited, { armed: false })).toBe("endedRestartable")
    // A shell that exits again after its replacement keeps the prompt line.
    expect(action({ code: PTY_GONE, reason: PTY_EXITED }, { armed: false })).toBe("endedRestartable")
  })

  it("never restarts a script terminal", () => {
    const exited = { code: 1000, reason: "" }
    expect(action(exited, { restartable: false })).toBe("ended")
    expect(action(exited, { restartable: false, armed: false })).toBe("ended")
  })

  it("retries a socket that never opened, but reports an established disconnect", () => {
    expect(action({ code: 1000, reason: "closed" }, { opened: false, attached: false })).toBe("retry")
    expect(action({ code: 1006, reason: "" }, { opened: false, attached: false })).toBe("retry")
    expect(action({ code: 1006, reason: "" }, { opened: false, attached: true })).toBe("endedRestartable")
    // A gone PTY is known even when the socket never opened; retrying would only fail the ticket again.
    expect(action({ code: PTY_GONE, reason: PTY_EXITED }, { opened: false, attached: false })).toBe("restart")
  })

  it("recovers from a keystroke only when the shell is known to be gone", () => {
    expect(recoversOnInput({ disconnected: true, reply: false })).toBe(true)
    expect(recoversOnInput({ disconnected: true, reply: true })).toBe(false)
    expect(recoversOnInput({ disconnected: false, reply: false })).toBe(false)
  })
})
