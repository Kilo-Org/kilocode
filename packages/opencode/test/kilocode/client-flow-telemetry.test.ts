import { describe, test, expect, spyOn } from "bun:test"
import { Telemetry } from "@kilocode/kilo-telemetry"
import {
  accountContextFailureReason,
  catalogFailureReason,
  failureReasonForError,
  trackClientFlowFailure,
} from "@/kilocode/client-flow-telemetry"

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
})

describe("failureReasonForError", () => {
  test("maps the wire pending marker to sign_in_in_progress and keeps settled reasons", () => {
    expect(failureReasonForError("pending")).toBe("sign_in_in_progress")
    expect(failureReasonForError("already_signed_in")).toBe("already_signed_in")
    expect(failureReasonForError("rate_limited")).toBe("rate_limited")
  })
})

describe("catalogFailureReason", () => {
  test("never reports pending or versionless signed_in as signed_out", () => {
    expect(catalogFailureReason({ state: "pending" })).toBe("sign_in_in_progress")
    expect(catalogFailureReason({ state: "signed_in" })).toBe("store_inconsistent")
    expect(catalogFailureReason({ state: "signed_out" })).toBe("signed_out")
  })

  test("keeps the settled failure reason", () => {
    expect(catalogFailureReason({ state: "failed", reason: "inactive" })).toBe("inactive")
    expect(catalogFailureReason({ state: "failed", reason: "unavailable" })).toBe("unavailable")
    expect(catalogFailureReason({ state: "failed" })).toBe("unknown")
  })
})

describe("accountContextFailureReason", () => {
  test("reduces context denial reasons to allowlisted slugs", () => {
    expect(accountContextFailureReason("organization_locked")).toBe("organization_access_blocked")
    expect(accountContextFailureReason("personal_account_disabled")).toBe("organization_access_blocked")
    expect(accountContextFailureReason("lock_conflict")).toBe("organization_access_blocked")
    expect(accountContextFailureReason("locked_elsewhere")).toBe("organization_access_blocked")
    expect(accountContextFailureReason("locked_organization_access_blocked")).toBe("organization_access_blocked")
    expect(accountContextFailureReason("organization_access_blocked")).toBe("organization_access_blocked")
    expect(accountContextFailureReason("credential_scope_mismatch")).toBe("account_mismatch")
    expect(accountContextFailureReason("organization_unknown")).toBe("account_mismatch")
    expect(accountContextFailureReason("context_changed")).toBe("account_mismatch")
    expect(accountContextFailureReason("policy_invalid")).toBe("invalid_response")
    expect(accountContextFailureReason("policy_update_required")).toBe("invalid_response")
    expect(accountContextFailureReason("credential_rejected")).toBe("unauthorized")
    expect(accountContextFailureReason("policy_unauthorized")).toBe("unauthorized")
    expect(accountContextFailureReason("context_unavailable")).toBe("unavailable")
    expect(accountContextFailureReason("policy_unavailable")).toBe("unavailable")
  })

  test("org_switch emission for a context denial carries no denial message", () => {
    const track = spyOn(Telemetry, "trackClientFailure").mockReturnValue(true)
    try {
      trackClientFlowFailure(
        "org_switch",
        accountContextFailureReason("locked_organization_access_blocked"),
        409,
      )
      expect(track).toHaveBeenCalledWith(
        expect.objectContaining({ flow: "org_switch", reason: "organization_access_blocked", http_status: 409 }),
      )
    } finally {
      track.mockRestore()
    }
  })
})
