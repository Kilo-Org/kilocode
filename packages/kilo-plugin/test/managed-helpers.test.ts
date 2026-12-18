import { expect, test } from "bun:test"
import { authorizationFailure, failureMessage } from "../src/gateway/managed-helpers"

const grantLimit =
  "Too many active Kilo sign-ins for this app. Disconnect an existing sign-in from your Kilo profile and retry."

test("a denied sign-in with the grant_limit detail maps to the actionable fixed copy", () => {
  const error = { reason: "denied", detail: "grant_limit" }
  expect(failureMessage(error)).toBe(grantLimit)
  const failure = authorizationFailure(error)
  expect(failure).toMatchObject({ reason: "denied", detail: "grant_limit" })
  expect(failure.message).toBe(grantLimit)
})

test("a denied sign-in without an allowlisted detail keeps the closed denied copy", () => {
  for (const error of [{ reason: "denied" }, { reason: "denied", detail: "too many grants; issuer text" }]) {
    expect(failureMessage(error)).toBe("The Kilo sign-in was denied.")
    const failure = authorizationFailure(error)
    expect(failure.detail).toBeUndefined()
    expect(failure.message).toBe("The Kilo sign-in was denied.")
  }
})
