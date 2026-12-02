import { describe, expect, test } from "bun:test"
import { AccountError, EventsReauthorizationRequired } from "@/kilocode/account/uts"
import {
  PRESENCE_REAUTHORIZE,
  classifyPresenceFailure,
  readPresenceCredential,
  type PresenceCredential,
} from "@/kilocode/presence/credential"

const credential: PresenceCredential = { token: "token", owner: "owner", isCurrent: () => true }

describe("presence credential states", () => {
  test("a signed-in account yields its freshly minted token", async () => {
    expect(await readPresenceCredential(async () => credential)).toEqual({ kind: "ready", credential })
  })

  test("no credential means signed out", async () => {
    expect(await readPresenceCredential(async () => undefined)).toEqual({ kind: "signed_out" })
  })

  test("a transient account failure is retryable", async () => {
    expect(await readPresenceCredential(async () => Promise.reject(new AccountError("busy", "account_busy")))).toEqual({
      kind: "retry",
      message: "busy",
    })
  })

  test("a grant without the event scope needs a new sign-in", async () => {
    expect(await readPresenceCredential(async () => Promise.reject(new EventsReauthorizationRequired()))).toEqual({
      kind: "refused",
      message: PRESENCE_REAUTHORIZE,
    })
  })

  test("an inactive sign-in needs a new sign-in", () => {
    expect(classifyPresenceFailure(new AccountError("run account logout", "inactive"))).toEqual({
      kind: "refused",
      message: "run account logout",
    })
  })

  test("an unknown failure is retryable", () => {
    expect(classifyPresenceFailure(new Error("socket closed"))).toEqual({ kind: "retry", message: "socket closed" })
  })
})
