import { describe, expect, test } from "bun:test"
import type { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { accountAction, readProfile, type ProfileRpc } from "../webview-ui/src/v2/profile-account"

const account = (organizationID: string | null) => ({ profile: { organizationID } })
const shown = (organizationID: string | null) => account(organizationID)

const profile: KiloGatewayRpc.Profile = {
  email: "user@example.test",
  name: "Test User",
  organizations: [],
  hasPersonalAccount: true,
  organizationID: null,
}

function mockRpc(overrides: Partial<ProfileRpc> = {}): ProfileRpc {
  return {
    authStatus: async () => ({
      authenticated: true,
      organizationID: null,
      server: "https://api.kilo.ai",
      method: "oauth",
    }),
    profile: async () => profile,
    balance: async () => ({ balance: 4.25 }),
    kiloPass: async () => null,
    ...overrides,
  }
}

describe("accountAction", () => {
  test("reloads the account after a sign-in", () => {
    expect(accountAction(null, { authenticated: true, organizationID: "selected" }, false)).toBe("refresh")
  })

  test("keeps the shown account while the reading still matches it", () => {
    expect(accountAction(shown("selected"), { authenticated: true, organizationID: "selected" }, false)).toBe("none")
  })

  test("reloads a stale account when provider.updated confirms authentication", () => {
    expect(
      accountAction(shown("selected"), { authenticated: true, organizationID: "selected" }, false, "unavailable"),
    ).toBe("refresh")
  })

  test("reloads when a legacy cleanup appears or clears for the shown account", () => {
    const pending = {
      authenticated: true,
      organizationID: "selected",
      uts: { state: "signed_in", cleanupPending: true },
    }
    expect(accountAction(shown("selected"), pending, false)).toBe("refresh")
    expect(
      accountAction(
        { ...shown("selected"), cleanupPending: true },
        { authenticated: true, organizationID: "selected", uts: { state: "signed_in" } },
        false,
      ),
    ).toBe("refresh")
    expect(accountAction({ ...shown("selected"), cleanupPending: true }, pending, false)).toBe("none")
  })

  test("reloads the account after a team switch in another client", () => {
    expect(accountAction(shown("selected"), { authenticated: true, organizationID: "first" }, false)).toBe("refresh")
  })

  test("keeps the account through the signed-out reading the Gateway publishes before a reload", () => {
    expect(accountAction(shown("selected"), { authenticated: false, organizationID: null }, false)).toBe("hold")
    // A token refresh, a retry, or a team switch can publish several of these readings.
    expect(accountAction(shown("selected"), undefined, false)).toBe("hold")
  })

  test("clears the account when the next reading also reports signed out", () => {
    expect(accountAction(shown("selected"), { authenticated: false, organizationID: null }, true)).toBe("clear")
    expect(accountAction(shown("selected"), undefined, true)).toBe("clear")
  })

  test("keeps the account through a nonterminal managed reading instead of treating it as sign-out", () => {
    for (const state of ["pending", "failed"] as const) {
      expect(
        accountAction(shown("selected"), { authenticated: false, organizationID: null, uts: { state } }, true),
      ).toBe("none")
    }
  })

  test("clears an expired or unavailable status when a real sign-out follows", () => {
    expect(accountAction(null, { authenticated: false, organizationID: null }, false, "expired")).toBe("hold")
    expect(accountAction(null, { authenticated: false, organizationID: null }, true, "expired")).toBe("clear")
    expect(accountAction(null, { authenticated: false, organizationID: null }, false, "unavailable")).toBe("hold")
    expect(accountAction(null, { authenticated: false, organizationID: null }, true, "unavailable")).toBe("clear")
  })

  test("does nothing before the first read or after a shown sign-out", () => {
    expect(accountAction(undefined, undefined, false)).toBe("none")
    expect(accountAction(null, { authenticated: false, organizationID: null }, false)).toBe("none")
    expect(accountAction(null, undefined, true)).toBe("none")
  })
})

describe("readProfile", () => {
  test("returns ok with profile, balance and kiloPass", async () => {
    expect(await readProfile(mockRpc())).toEqual({
      kind: "ok",
      data: { profile, balance: { balance: 4.25 }, kiloPass: null },
    })
  })

  test("returns signedOut when nobody is signed in", async () => {
    expect(
      await readProfile(
        mockRpc({
          authStatus: async () => ({ authenticated: false, organizationID: null, server: "https://api.kilo.ai" }),
        }),
      ),
    ).toEqual({ kind: "signedOut" })
  })

  test("a legacy-only account offers Reconnect without requesting profile data", async () => {
    const unexpected = async () => {
      throw new Error("unexpected account read")
    }
    expect(
      await readProfile(
        mockRpc({
          authStatus: async () => ({ authenticated: false, legacyAccount: true, organizationID: null, server: "uts" }),
          profile: unexpected,
          balance: unexpected,
          kiloPass: unexpected,
        }),
      ),
    ).toEqual({ kind: "reconnect" })
  })

  test("a signed-in account that still owes the legacy removal reports cleanup as pending", async () => {
    const authStatus = async () => ({
      authenticated: true,
      legacyAccount: true,
      organizationID: null,
      server: "uts",
      uts: { state: "signed_in" as const, displayName: "Test User", cleanupPending: true },
    })
    expect(await readProfile(mockRpc({ authStatus }))).toEqual({
      kind: "ok",
      data: { profile, balance: { balance: 4.25 }, kiloPass: null, cleanupPending: true },
    })
  })

  test("returns unavailable, not signedOut, for a nonterminal managed status", async () => {
    for (const uts of [{ state: "pending" as const }, { state: "failed" as const, reason: "revocation_pending" }]) {
      expect(
        await readProfile(
          mockRpc({
            authStatus: async () => ({
              authenticated: false,
              organizationID: null,
              server: "https://api.kilo.ai",
              uts,
            }),
          }),
        ),
      ).toEqual({ kind: "unavailable" })
    }
  })

  test("does not publish a profile snapshot that a completed sign-out superseded", async () => {
    let calls = 0
    expect(
      await readProfile(
        mockRpc({
          authStatus: async () =>
            calls++ === 0
              ? { authenticated: true, organizationID: null, server: "https://api.kilo.ai", method: "oauth" }
              : { authenticated: false, organizationID: null, server: "https://api.kilo.ai" },
        }),
      ),
    ).toEqual({ kind: "signedOut" })
  })

  test("does not approve a profile snapshot when the recheck itself fails", async () => {
    for (const [error, kind] of [
      [{ type: "unauthorized", message: "Not signed in" }, "signedOut"],
      [new TypeError("fetch failed"), "unavailable"],
    ] as const) {
      let calls = 0
      expect(
        await readProfile(
          mockRpc({
            authStatus: async () => {
              if (calls++ === 0)
                return { authenticated: true, organizationID: null, server: "https://api.kilo.ai", method: "oauth" }
              throw error
            },
          }),
        ),
      ).toEqual({ kind })
    }
  })

  test("re-reads for the replacement account when sign-in changed under a held profile", async () => {
    const other: KiloGatewayRpc.Profile = { ...profile, email: "other@example.test", name: "Other User" }
    let authCalls = 0
    let profileCalls = 0
    const signedIn = (displayName: string) => ({
      authenticated: true,
      organizationID: null,
      server: "https://api.kilo.ai",
      uts: { state: "signed_in" as const, displayName },
    })
    expect(
      await readProfile(
        mockRpc({
          // First framing check sees A; by the recheck B has replaced A, and the re-read sees B throughout.
          authStatus: async () => signedIn(authCalls++ === 0 ? "Test User" : "Other User"),
          profile: async () => (profileCalls++ === 0 ? profile : other),
        }),
      ),
    ).toEqual({ kind: "ok", data: { profile: other, balance: { balance: 4.25 }, kiloPass: null } })
  })

  test("re-reads when the replacement account shares the display name but not the email", async () => {
    const other: KiloGatewayRpc.Profile = { ...profile, email: "b@example.test" } // same name "Test User"
    let profileCalls = 0
    expect(
      await readProfile(
        mockRpc({
          // Both accounts frame as uts:Test User, so only the confirmation read's email can tell them apart:
          // held response A, then confirmation and every later read produce B.
          authStatus: async () => ({
            authenticated: true,
            organizationID: null,
            server: "https://api.kilo.ai",
            uts: { state: "signed_in" as const, displayName: "Test User" },
          }),
          profile: async () => (profileCalls++ === 0 ? profile : other),
        }),
      ),
    ).toEqual({ kind: "ok", data: { profile: other, balance: { balance: 4.25 }, kiloPass: null } })
  })

  test("discards a confirmation batch whose balance was produced after an account swap", async () => {
    const other: KiloGatewayRpc.Profile = { ...profile, email: "b@example.test" }
    let current = profile
    let balanceCalls = 0
    const heldBalance = Promise.withResolvers<{ balance: number }>()
    const reading = readProfile(
      mockRpc({
        authStatus: async () => ({
          authenticated: true,
          organizationID: null,
          server: "https://api.kilo.ai",
          uts: { state: "signed_in" as const, displayName: "Test User" },
        }),
        profile: async () => current,
        // The first batch's balance is held before it reaches the server; later reads answer for B at once.
        balance: async () => (balanceCalls++ === 0 ? heldBalance.promise : { balance: 9.5 }),
      }),
    )
    while (balanceCalls < 1) await Promise.resolve()
    current = other // sign out A and in as B in another client while the balance request is held
    heldBalance.resolve({ balance: 9.5 }) // B's balance, against both of A's profiles
    expect(await reading).toEqual({ kind: "ok", data: { profile: other, balance: { balance: 9.5 }, kiloPass: null } })
  })

  test("discards a confirmation batch whose balance was produced after an organization switch", async () => {
    const teamA: KiloGatewayRpc.Profile = { ...profile, organizationID: "team-a" }
    const teamB: KiloGatewayRpc.Profile = { ...profile, organizationID: "team-b" } // same email, same login
    let current = teamA
    let balanceCalls = 0
    const heldBalance = Promise.withResolvers<{ balance: number }>()
    const reading = readProfile(
      mockRpc({
        authStatus: async () => ({
          authenticated: true,
          organizationID: current.organizationID,
          server: "https://api.kilo.ai",
          method: "oauth",
        }),
        profile: async () => current,
        balance: async () => (balanceCalls++ === 0 ? heldBalance.promise : { balance: 9.5 }),
      }),
    )
    while (balanceCalls < 1) await Promise.resolve()
    current = teamB // the same user switches team in another client while the balance request is held
    heldBalance.resolve({ balance: 9.5 }) // Team B's balance, against both Team A profiles
    expect(await reading).toEqual({ kind: "ok", data: { profile: teamB, balance: { balance: 9.5 }, kiloPass: null } })
  })

  test("returns expired when a stored OAuth login is rejected with unauthorized", async () => {
    expect(
      await readProfile(
        mockRpc({
          profile: async () => {
            throw { type: "unauthorized", message: "Invalid token" }
          },
        }),
      ),
    ).toEqual({ kind: "expired" })
  })

  test("returns signedOut if the OAuth login was removed before the second authStatus check", async () => {
    let calls = 0
    expect(
      await readProfile(
        mockRpc({
          authStatus: async () =>
            calls++ === 0
              ? { authenticated: true, organizationID: null, server: "https://api.kilo.ai", method: "oauth" }
              : { authenticated: false, organizationID: null, server: "https://api.kilo.ai" },
          profile: async () => {
            throw { type: "unauthorized", message: "Not signed in" }
          },
        }),
      ),
    ).toEqual({ kind: "signedOut" })
  })

  test("does not call a stored API key or env login expired on unauthorized", async () => {
    for (const method of ["key", undefined] as const) {
      expect(
        await readProfile(
          mockRpc({
            authStatus: async () => ({
              authenticated: true,
              organizationID: null,
              server: "https://api.kilo.ai",
              ...(method ? { method } : {}),
            }),
            profile: async () => {
              throw { type: "unauthorized", message: "Invalid token" }
            },
          }),
        ),
      ).toEqual({ kind: "signedOut" })
    }
  })

  test("returns unavailable when rpc.profile fails with failed or throws", async () => {
    expect(
      await readProfile(
        mockRpc({
          profile: async () => {
            throw { type: "failed", message: "Profile fetch failed with status 500" }
          },
        }),
      ),
    ).toEqual({ kind: "unavailable" })

    expect(
      await readProfile(
        mockRpc({
          profile: async () => {
            throw new TypeError("fetch failed")
          },
        }),
      ),
    ).toEqual({ kind: "unavailable" })
  })

  test("returns unavailable when rpc.authStatus throws a transport error", async () => {
    expect(
      await readProfile(
        mockRpc({
          authStatus: async () => {
            throw new TypeError("fetch failed")
          },
        }),
      ),
    ).toEqual({ kind: "unavailable" })
  })
})
