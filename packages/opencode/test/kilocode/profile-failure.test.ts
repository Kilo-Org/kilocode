import { expect, test } from "bun:test"
import { profileFailure } from "@/kilocode/profile-failure"

const unavailable = "Could not load your Kilo profile. Kilo may be unreachable, try again later."

test("a signed-out 401 tells the user to sign in, not that the login was rejected", async () => {
  const message = await profileFailure(401, async () => ({ data: { uts: { state: "signed_out" } } }), unavailable)
  expect(message).toBe("You are signed out of Kilo Gateway. Run /connect to sign in.")
  expect(message).not.toContain("expired or been revoked")
})

test("an inactive or rejected 401 keeps the rejected-login message", async () => {
  const rejected = await profileFailure(401, async () => ({ data: { uts: { state: "failed" } } }), unavailable)
  expect(rejected).toContain("Kilo did not accept your login. It may have expired or been revoked.")
  expect(rejected).toContain("`kilo account login`")
  expect(await profileFailure(401, async () => ({ data: {} }), unavailable)).toBe(rejected)
  expect(await profileFailure(401, () => Promise.reject(new Error("status down")), unavailable)).toBe(rejected)
})

test("a non-401 failure reports the profile unavailable without asking the auth status", async () => {
  let asked = false
  const auth = async () => {
    asked = true
    return { data: { uts: { state: "signed_out" } } }
  }
  expect(await profileFailure(500, auth, unavailable)).toBe(unavailable)
  expect(await profileFailure(undefined, auth, unavailable)).toBe(unavailable)
  expect(asked).toBe(false)
})
