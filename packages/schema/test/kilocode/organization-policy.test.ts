import { expect, test } from "bun:test"
import { Schema } from "effect"
import { KiloOrganizationPolicyRpc } from "../../src/kilocode/organization-policy.js"

test("policy state accepts personal, neutral, active and unavailable scopes", () => {
  const decode = Schema.decodeUnknownSync(KiloOrganizationPolicyRpc.State)
  expect(decode({ status: "personal" })).toEqual({ status: "personal" })
  expect(decode({ status: "disabled", organizationID: "org", revision: 0, unrestricted: true })).toEqual({
    status: "disabled",
    organizationID: "org",
    revision: 0,
    unrestricted: true,
  })
  expect(
    decode({
      status: "active",
      organizationID: "org",
      revision: 3,
      unrestricted: false,
      flags: { disableClientByok: true, hideSessionDollarValues: true },
    }),
  ).toEqual({
    status: "active",
    organizationID: "org",
    revision: 3,
    unrestricted: false,
    flags: { disableClientByok: true, hideSessionDollarValues: true },
  })
  for (const reason of KiloOrganizationPolicyRpc.UnavailableReasons) {
    expect(decode({ status: "unavailable", organizationID: null, reason })).toEqual({
      status: "unavailable",
      organizationID: null,
      reason,
    })
  }
  expect(() =>
    decode({ status: "active", organizationID: "org", revision: 1, unrestricted: true, flags: { disableTelemetry: false } }),
  ).toThrow()
})

test("policy flags carry only resolved true restrictions", () => {
  const decode = Schema.decodeUnknownSync(KiloOrganizationPolicyRpc.Flags)
  expect(decode({})).toEqual({})
  for (const flag of ["disableAutoApprove", "disableTelemetry", "hideSessionDollarValues", "disableClientByok"]) {
    expect(decode({ [flag]: true })).toEqual({ [flag]: true })
  }
  expect(decode({ disableAutoApprove: true, disableClientByok: true, disableTelemetry: true })).toEqual({
    disableAutoApprove: true,
    disableClientByok: true,
    disableTelemetry: true,
  })
})

test("dollar visibility is shown only for a live visible decision", () => {
  const decode = Schema.decodeUnknownSync(KiloOrganizationPolicyRpc.Visibility)
  const visible = decode({ status: "visible" })
  const expiring = decode({ status: "visible", expiresAt: 100 })
  const restricted = decode({ status: "restricted" })
  const unavailable = decode({ status: "unavailable" })
  expect(KiloOrganizationPolicyRpc.showsDollars(visible, 200)).toBeTrue()
  expect(KiloOrganizationPolicyRpc.showsDollars(expiring, 99)).toBeTrue()
  expect(KiloOrganizationPolicyRpc.showsDollars(expiring, 100)).toBeFalse()
  expect(KiloOrganizationPolicyRpc.showsDollars(restricted, 0)).toBeFalse()
  expect(KiloOrganizationPolicyRpc.showsDollars(unavailable, 0)).toBeFalse()
})

test("telemetry decision is a boolean allowance", () => {
  const decode = Schema.decodeUnknownSync(KiloOrganizationPolicyRpc.Telemetry)
  expect(decode({ allowed: true })).toEqual({ allowed: true })
  expect(decode({ allowed: false })).toEqual({ allowed: false })
  expect(() => decode({ allowed: "true" })).toThrow()
})
