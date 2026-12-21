import { describe, test, expect, spyOn } from "bun:test"
import { Telemetry } from "@kilocode/kilo-telemetry"
import { trackClientFlowFailure } from "@/kilocode/client-flow-telemetry"

describe("trackClientFlowFailure", () => {
  test("emits a structured sign_in failure for already_signed_in on the host surface", () => {
    const platform = process.env.KILO_PLATFORM
    process.env.KILO_PLATFORM = "vscode"
    const track = spyOn(Telemetry, "trackClientFailure").mockReturnValue(true)
    try {
      trackClientFlowFailure("sign_in", "already_signed_in", 409)
      expect(track).toHaveBeenCalledWith({
        surface: "vscode",
        flow: "sign_in",
        reason: "already_signed_in",
        http_status: 409,
      })
    } finally {
      track.mockRestore()
      if (platform === undefined) delete process.env.KILO_PLATFORM
      else process.env.KILO_PLATFORM = platform
    }
  })

  test("reduces free-text reasons carrying PII to unknown before sending", () => {
    const track = spyOn(Telemetry, "trackClientFailure").mockReturnValue(true)
    try {
      trackClientFlowFailure("profile_load", "401 for user@example.com token=secret", 401)
      expect(track).toHaveBeenCalledWith(
        expect.objectContaining({ flow: "profile_load", reason: "unknown", http_status: 401 }),
      )
      expect(JSON.stringify(track.mock.calls)).not.toContain("user@example.com")
      expect(JSON.stringify(track.mock.calls)).not.toContain("secret")
    } finally {
      track.mockRestore()
    }
  })

  test("never throws when the telemetry sink throws", () => {
    const track = spyOn(Telemetry, "trackClientFailure").mockImplementation(() => {
      throw new Error("sink down")
    })
    try {
      expect(() => trackClientFlowFailure("commit_message", "generation_failed")).not.toThrow()
    } finally {
      track.mockRestore()
    }
  })
})
