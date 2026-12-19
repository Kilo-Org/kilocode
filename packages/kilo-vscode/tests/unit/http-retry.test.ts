import { describe, expect, it } from "bun:test"
import { retryableRequest } from "../../src/util/retry"

describe("retryableRequest", () => {
  it.each([
    "policy_unavailable",
    "policy_unauthorized",
    "policy_invalid",
    "policy_update_required",
    "organization_locked",
    "locked_organization_access_blocked",
    "personal_account_disabled",
    "organization_unknown",
    "credential_scope_mismatch",
    "session_scope_changed",
    "session_scope_unknown",
    "execution_unavailable",
    "credential_rejected",
    "context_invalid",
    "organization_access_blocked",
  ])("does not retry terminal account admission refusal %s", (reason) => {
    expect(retryableRequest(409, { reason, message: "server copy can change" })).toBe(false)
  })

  it("retries transient account admission reasons", () => {
    expect(retryableRequest(409, { reason: "context_changed" })).toBe(true)
    expect(retryableRequest(409, { reason: "lock_conflict" })).toBe(true)
    expect(retryableRequest(409, { reason: "context_unavailable" })).toBe(true)
  })

  it("keeps unrelated conflicts and transient statuses retryable", () => {
    expect(retryableRequest(409, { error: "session_busy" })).toBe(true)
    expect(retryableRequest(409, undefined)).toBe(true)
    expect(retryableRequest(503, undefined)).toBe(true)
  })

  it("does not depend on the English error copy when no structured reason exists", () => {
    expect(
      retryableRequest(409, {
        message: "Update Kilo to use this organization's permission policy.",
      }),
    ).toBe(true)
  })
})
