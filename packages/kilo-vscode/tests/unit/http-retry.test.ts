import { describe, expect, it } from "bun:test"
import { retryableRequest } from "../../src/util/retry"

describe("retryableRequest", () => {
  it.each([
    "Update Kilo to use this organization's permission policy.",
    "The organization permission policy is unavailable. Retry before starting work.",
    "This Kilo credential cannot read the organization's permission policy.",
  ])("does not retry an organization policy refusal", (message) => {
    expect(retryableRequest(409, message)).toBe(false)
  })

  it("keeps unrelated conflicts and transient statuses retryable", () => {
    expect(retryableRequest(409, "The session is temporarily busy.")).toBe(true)
    expect(retryableRequest(503, "Service unavailable")).toBe(true)
  })
})
