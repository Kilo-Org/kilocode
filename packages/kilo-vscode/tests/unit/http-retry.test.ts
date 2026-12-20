import { describe, expect, it } from "bun:test"
import { accountReason, retryableRequest } from "../../src/util/retry"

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
    "credential_rejected",
    "context_invalid",
    "organization_access_blocked",
    "lock_conflict",
  ])("does not retry terminal account admission refusal %s", (reason) => {
    expect(retryableRequest(409, { reason, message: "server copy can change" })).toBe(false)
  })

  it("retries transient account admission reasons", () => {
    expect(retryableRequest(409, { reason: "context_changed" })).toBe(true)
    expect(retryableRequest(409, { reason: "context_unavailable" })).toBe(true)
    expect(retryableRequest(409, { reason: "execution_unavailable" })).toBe(true)
  })

  it("keeps unrelated conflicts and transient statuses retryable", () => {
    expect(retryableRequest(409, { error: "session_busy" })).toBe(true)
    expect(retryableRequest(409, undefined)).toBe(true)
    expect(retryableRequest(503, undefined)).toBe(true)
  })

  it("only uses account reasons for conflict responses", () => {
    expect(retryableRequest(503, { reason: "policy_update_required" })).toBe(true)
    expect(retryableRequest(400, { reason: "policy_update_required" })).toBe(false)
  })

  it("does not depend on the English error copy when no structured reason exists", () => {
    expect(
      retryableRequest(409, {
        message: "Update Kilo to use this organization's permission policy.",
      }),
    ).toBe(true)
  })
})

describe("accountReason", () => {
  it("extracts structured reasons from direct and nested error bodies", () => {
    expect(accountReason({ reason: "policy_update_required" })).toBe("policy_update_required")
    expect(accountReason({ data: { reason: "policy_unavailable" } })).toBe("policy_unavailable")
    expect(accountReason({ error: { reason: "policy_unauthorized" } })).toBe("policy_unauthorized")
    expect(accountReason({ cause: { reason: "policy_invalid" } })).toBe("policy_invalid")
  })

  it("ignores errors without a string reason", () => {
    expect(accountReason(undefined)).toBeUndefined()
    expect(accountReason("policy_update_required")).toBeUndefined()
    expect(accountReason({ reason: 1 })).toBeUndefined()
    expect(accountReason({ message: "no reason" })).toBeUndefined()
  })
})
