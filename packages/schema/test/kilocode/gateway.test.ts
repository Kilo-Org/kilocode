import { expect, test } from "bun:test"
import { Schema } from "effect"
import { KiloGatewayRpc } from "../../src/kilocode/gateway.js"

test("managed status distinguishes explicit absence from a missing version", () => {
  const decode = Schema.decodeUnknownSync(KiloGatewayRpc.ManagedAuthStatus)
  const signedOut = { state: "signed_out" } as const
  const signedIn = { state: "signed_in", displayName: "Fixture" } as const
  expect(decode(signedOut)).toEqual(signedOut)
  expect(decode({ ...signedOut, version: null })).toEqual({ ...signedOut, version: null })
  expect(decode(signedIn)).toEqual(signedIn)
  expect("pendingOrganizationID" in decode(signedIn)).toBe(false)
  expect(decode({ ...signedIn, version: "fixture-version" })).toEqual({ ...signedIn, version: "fixture-version" })
  expect(decode({ ...signedIn, version: "fixture-version", pendingOrganizationID: "org-1" })).toEqual({
    ...signedIn,
    version: "fixture-version",
    pendingOrganizationID: "org-1",
  })
  const encode = Schema.encodeSync(KiloGatewayRpc.ManagedAuthStatus)
  const encodedOmitted = encode({ ...signedIn, pendingOrganizationID: undefined })
  expect(encodedOmitted).toEqual(signedIn)
  expect("pendingOrganizationID" in encodedOmitted).toBe(false)
  expect(encode({ ...signedIn, pendingOrganizationID: "org-1" })).toEqual({
    ...signedIn,
    pendingOrganizationID: "org-1",
  })
  expect(decode({ state: "pending" })).toEqual({ state: "pending" })
  expect(decode({ state: "failed", reason: "inactive" })).toEqual({ state: "failed", reason: "inactive" })
  expect(() => decode({ ...signedIn, version: null })).toThrow()
})

test("gateway profile and balance accept legacy payloads and preserve a supplied version", () => {
  const profile = {
    email: "fixture@example.invalid",
    organizations: [],
    hasPersonalAccount: true,
    organizationID: null,
  }
  const balance = { balance: 0, isDepleted: true }
  const accountVersion = "fixture-version"
  const decodeProfile = Schema.decodeUnknownSync(KiloGatewayRpc.Profile)
  const decodeBalance = Schema.decodeUnknownSync(KiloGatewayRpc.Balance)
  expect(decodeProfile(profile)).toEqual(profile)
  expect(decodeProfile({ ...profile, accountVersion })).toEqual({ ...profile, accountVersion })
  expect(decodeBalance(balance)).toEqual(balance)
  expect(decodeBalance({ ...balance, accountVersion })).toEqual({ ...balance, accountVersion })
})
