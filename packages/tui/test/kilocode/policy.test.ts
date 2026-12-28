import { describe, expect, test } from "bun:test"
import type { PermissionManagedState } from "@kilocode/sdk/v2"
import {
  autoApproveManaged,
  autoApproveUnavailable,
  byok,
  byokMessage,
  byokRestricted,
  canPromptProviderConnect,
  localAutoApproveBlock,
  localAutoApproveWarning,
  manualApprovals,
  oneTimeApproval,
  organizationError,
  policyRefusal,
  policyRefusalActive,
  policyUpdateRequired,
  providerAllowed,
  savedAutoApproveMessage,
  unrestrictedBlocked,
} from "../../src/kilocode/policy"

type Flags = {
  disable_auto_approve?: true
  disable_telemetry?: true
  hide_session_dollar_values?: true
  disable_client_byok?: true
}

const active = (flags: Flags = {}, unrestricted = true): PermissionManagedState => ({
  status: "active",
  organization: "org",
  revision: 1,
  unrestricted,
  ...(Object.keys(flags).length ? { client_configuration: flags } : {}),
})

describe("organization policy copy", () => {
  test("uses canonical shared sentences", () => {
    expect(oneTimeApproval).toBe("Your organization requires a one-time approval for this action.")
    expect(manualApprovals).toBe("Your organization requires manual approvals.")
    expect(autoApproveManaged).toBe("Your organization requires manual approvals. Your saved setting is unchanged.")
    expect(autoApproveUnavailable).toBe("Auto-approve is unavailable until the permission policy can be verified.")
    expect(unrestrictedBlocked).toBe("Your organization does not allow unrestricted mode.")
    expect(byokRestricted).toContain("Your organization restricts local inference credentials.")
  })
})

describe("auto-approve policy messages", () => {
  test("blocks saved auto-approve for unavailable, manual, and unrestricted policies", () => {
    expect(savedAutoApproveMessage(undefined)).toBe(autoApproveUnavailable)
    expect(savedAutoApproveMessage({ status: "unavailable", organization: "org", reason: "unavailable" })).toBe(
      autoApproveUnavailable,
    )
    expect(savedAutoApproveMessage({ status: "unavailable", organization: "org", reason: "update-required" })).toBe(
      policyUpdateRequired,
    )
    expect(savedAutoApproveMessage(active({ disable_auto_approve: true }))).toBe(autoApproveManaged)
    expect(savedAutoApproveMessage(active({}, false))).toContain(unrestrictedBlocked)
    expect(savedAutoApproveMessage(active())).toBeUndefined()
    expect(savedAutoApproveMessage({ status: "personal" })).toBeUndefined()
  })

  test("guards local auto-approve and warns on unrestricted denial without blocking enabled mode", () => {
    expect(localAutoApproveBlock(undefined)).toBe(autoApproveUnavailable)
    expect(localAutoApproveBlock({ status: "unavailable", organization: "org", reason: "unavailable" })).toBe(
      autoApproveUnavailable,
    )
    expect(localAutoApproveBlock(active({ disable_auto_approve: true }))).toBe(manualApprovals)
    expect(localAutoApproveBlock(active({}, false))).toBeUndefined()
    expect(localAutoApproveWarning(active({}, false))).toBe(unrestrictedBlocked)
    expect(localAutoApproveWarning(active({ disable_auto_approve: true }, false))).toBeUndefined()
    expect(localAutoApproveWarning(active())).toBeUndefined()
  })
})

describe("BYOK policy", () => {
  test("reports allowed, restricted, and unavailable states", () => {
    expect(byok(undefined)).toBe("unavailable")
    expect(byok({ status: "unavailable", organization: "org", reason: "unavailable" })).toBe("unavailable")
    expect(byok({ status: "personal" })).toBe("allowed")
    expect(byok({ status: "disabled", organization: "org", revision: 1, unrestricted: true })).toBe("allowed")
    expect(byok(active({ disable_client_byok: true }))).toBe("restricted")
    expect(byokMessage(active({ disable_client_byok: true }))).toBe(byokRestricted)
    expect(byokMessage(undefined)).toContain("verified account and permission policy")
  })

  test("allows Kilo Gateway and console-managed providers when BYOK is restricted", () => {
    const state = active({ disable_client_byok: true })
    expect(providerAllowed("kilo", state, [])).toBe(true)
    expect(providerAllowed("byok-fixture", state, [])).toBe(false)
    expect(providerAllowed("org-provider", state, ["org-provider"])).toBe(true)
    expect(providerAllowed("byok-fixture", active(), [])).toBe(true)
  })
})

describe("account context policy refusals", () => {
  test("extracts policy refusals from SDK errors and resolves them against policy state", () => {
    const error = new Error("refused", {
      cause: {
        body: {
          name: "KiloPromptAccountContextError",
          data: {
            reason: "policy_update_required",
            message: "Update Kilo to use this organization's permission policy.",
          },
        },
      },
    })
    const refusal = policyRefusal(error)
    expect(refusal).toEqual({
      reason: "policy_update_required",
      stateReason: "update-required",
      message: policyUpdateRequired,
    })
    expect(policyRefusalActive(refusal!, undefined)).toBe(true)
    expect(
      policyRefusalActive(refusal!, { status: "unavailable", organization: "org", reason: "update-required" }),
    ).toBe(true)
    expect(policyRefusalActive(refusal!, { status: "unavailable", organization: "org", reason: "unavailable" })).toBe(
      false,
    )
    expect(policyRefusalActive(refusal!, active())).toBe(false)
    expect(policyRefusal(new Error("plain failure"))).toBeUndefined()
  })

  test("falls back to canonical messages when the body omits one", () => {
    const error = new Error("refused", {
      cause: { body: { name: "KiloAccountContextError", data: { reason: "policy_unavailable" } } },
    })
    expect(policyRefusal(error)).toMatchObject({
      reason: "policy_unavailable",
      stateReason: "unavailable",
      message: "Kilo could not verify your organization's permission policy. Try again later.",
    })
  })

  test("parses flat account-context wire bodies and raw SDK error results", () => {
    const flat = new Error("refused", {
      cause: {
        body: {
          _tag: "KiloPromptAccountContextError",
          reason: "policy_update_required",
          message: "Update Kilo to use this organization's permission policy.",
        },
      },
    })
    expect(policyRefusal(flat)).toEqual({
      reason: "policy_update_required",
      stateReason: "update-required",
      message: policyUpdateRequired,
    })
    expect(
      policyRefusal({
        _tag: "KiloAccountContextError",
        reason: "policy_unavailable",
        message: "",
      }),
    ).toMatchObject({ reason: "policy_unavailable", stateReason: "unavailable" })
    expect(
      policyRefusal({
        data: {
          reason: "policy_invalid",
          message: "Bad policy body",
        },
      }),
    ).toEqual({ reason: "policy_invalid", stateReason: "invalid", message: "Bad policy body" })
    expect(policyRefusal({ _tag: "KiloAccountContextError", reason: "toString" })).toBeUndefined()
  })

  test("detects organization-attributed tool errors", () => {
    expect(organizationError('Tool "read" is blocked by your organization\'s policy.')).toBe(true)
    expect(organizationError("Organization permission policy changed before execution.")).toBe(true)
    expect(organizationError("File not found")).toBe(false)
    expect(organizationError(undefined)).toBe(false)
  })

  test("does not prompt for provider credentials when the permission policy is unavailable", () => {
    expect(canPromptProviderConnect(undefined)).toBe(false)
    expect(canPromptProviderConnect({ status: "unavailable", organization: "org", reason: "update-required" })).toBe(
      false,
    )
    expect(canPromptProviderConnect({ status: "personal" })).toBe(true)
    expect(canPromptProviderConnect(active())).toBe(true)
  })
})
