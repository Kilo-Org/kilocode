import { describe, expect, it } from "bun:test"
import { PTY_EXITED, PTY_GONE, shellEnded, TERMINAL_UNAVAILABLE } from "../src/agent-manager/pty-close"

describe("pty close contract", () => {
  it("only confirms the shell ended when the relay reports a gone PTY", () => {
    expect(shellEnded({ code: PTY_GONE, reason: PTY_EXITED })).toBe(true)
    expect(shellEnded({ code: 1000, reason: "" })).toBe(false)
    expect(shellEnded({ code: 1000, reason: "detached" })).toBe(false)
    expect(shellEnded({ code: PTY_GONE, reason: TERMINAL_UNAVAILABLE })).toBe(false)
    expect(shellEnded({ code: 4404, reason: "session not found" })).toBe(false)
    expect(shellEnded({ code: 1006, reason: "" })).toBe(false)
    expect(shellEnded({ code: 4500, reason: "" })).toBe(false)
  })
})
