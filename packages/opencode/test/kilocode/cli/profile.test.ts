import { describe, expect, test } from "bun:test"

import type { LocalAccount } from "../../../src/kilocode/account/local"
import { managedAccount } from "../../../src/kilocode/account/serve"
import { AccountError } from "../../../src/kilocode/account/uts"
import { format, handle, payload, type AccountRead } from "../../../src/kilocode/cli/cmd/profile"

async function capture(args: { json: boolean; read: () => Promise<AccountRead> }) {
  const write = process.stdout.write.bind(process.stdout)
  const log = console.log
  const writes: string[] = []
  const lines: unknown[][] = []

  process.stdout.write = ((chunk: string | Uint8Array) => {
    writes.push(String(chunk))
    return true
  }) as typeof process.stdout.write
  console.log = (...values: unknown[]) => {
    lines.push(values)
  }

  try {
    await handle(args)
  } finally {
    process.stdout.write = write
    console.log = log
  }

  return { writes, lines }
}

async function failing(read: () => Promise<AccountRead>) {
  const errors: string[] = []
  const codes: number[] = []

  await handle({
    json: false,
    read,
    error: (msg) => errors.push(msg),
    exit: (code) => codes.push(code),
  })

  return { errors, codes }
}

const organizations = [
  { id: "org-1", name: "Team One", role: "admin" },
  { id: "org-2", name: "Team Two", role: "member" },
]

describe("profile CLI formatting", () => {
  test("formats personal balance for human output", () => {
    expect(
      format({
        name: null,
        email: "one@example.com",
        team: "Personal",
        organizationId: null,
        balance: 12.345,
      }),
    ).toBe("Email: one@example.com\nTeam: Personal\nBalance: $12.35")
  })

  test("formats profile name for human output", () => {
    expect(
      format({
        name: "User One",
        email: "one@example.com",
        team: "Team One",
        organizationId: "org-1",
        balance: 7,
      }),
    ).toBe("Name: User One\nEmail: one@example.com\nTeam: Team One\nBalance: $7.00")
  })

  test("creates JSON payload", () => {
    expect(
      payload({
        profile: {
          name: "User One",
          email: "one@example.com",
          organizations: [{ id: "org-1", name: "Team One", role: "admin" }],
        },
        balance: { balance: 3.5 },
        organizationId: "org-1",
      }),
    ).toEqual({
      name: "User One",
      email: "one@example.com",
      team: "Team One",
      organizationId: "org-1",
      balance: 3.5,
    })
  })

  test("writes human output for the managed account", async () => {
    const logs: string[] = []
    const write = process.stdout.write.bind(process.stdout)

    process.stdout.write = ((chunk: string | Uint8Array) => {
      logs.push(String(chunk))
      return true
    }) as typeof process.stdout.write

    try {
      await handle({
        json: false,
        read: async () => ({
          state: { state: "signed_in" },
          profile: { email: "one@example.com", name: "User One" },
          balance: 4,
        }),
      })
    } finally {
      process.stdout.write = write
    }

    expect(logs.join("")).toBe("Name: User One\nEmail: one@example.com\nTeam: Personal\nBalance: $4.00\n")
  })

  test("refuses a signed-out account", async () => {
    const errors: string[] = []
    const codes: number[] = []

    await handle({
      json: false,
      read: async () => ({ state: { state: "signed_out" } }),
      error: (msg) => errors.push(msg),
      exit: (code) => codes.push(code),
    })

    expect(errors).toEqual(["Not signed in to Kilo. Run `kilo account login` to sign in."])
    expect(codes).toEqual([1])
  })

  test("reports a failed account read without throwing", async () => {
    const errors: string[] = []
    const codes: number[] = []

    await handle({
      json: false,
      read: async () => {
        throw new Error("account store is unavailable")
      },
      error: (msg) => errors.push(msg),
      exit: (code) => codes.push(code),
    })

    expect(errors).toEqual([
      "Could not load your Kilo profile, try again later (account store is unavailable)",
    ])
    expect(codes).toEqual([1])
  })

  test("reports the selected organization in human output", async () => {
    const { writes } = await capture({
      json: false,
      read: async () => ({
        state: { state: "signed_in" },
        profile: { email: "one@example.com", name: "User One" },
        balance: 4,
        organization: "org-2",
        context: { profile: { organizations } },
      }),
    })

    expect(writes.join("")).toBe("Name: User One\nEmail: one@example.com\nTeam: Team Two\nPersonal balance: $4.00\n")
  })

  test("reports the selected organization in JSON output", async () => {
    const { lines } = await capture({
      json: true,
      read: async () => ({
        state: { state: "signed_in" },
        profile: { email: "one@example.com", name: "User One" },
        balance: 4,
        organization: "org-1",
        context: { profile: { organizations } },
      }),
    })

    expect(lines).toEqual([
      [
        JSON.stringify(
          { name: "User One", email: "one@example.com", team: "Team One", organizationId: "org-1", balance: 4, balanceScope: "personal" },
          null,
          2,
        ),
      ],
    ])
  })

  test("reports the organization balance when the read carries organization scope", async () => {
    const human = await capture({
      json: false,
      read: async () => ({
        state: { state: "signed_in" },
        profile: { email: "one@example.com", name: "User One" },
        balance: 4,
        balanceScope: "organization",
        organization: "org-1",
        context: { profile: { organizations } },
      }),
    })
    expect(human.writes.join("")).toBe("Name: User One\nEmail: one@example.com\nTeam: Team One\nBalance: $4.00\n")

    const json = await capture({
      json: true,
      read: async () => ({
        state: { state: "signed_in" },
        profile: { email: "one@example.com", name: "User One" },
        balance: 4,
        balanceScope: "organization",
        organization: "org-1",
        context: { profile: { organizations } },
      }),
    })
    expect(json.lines).toEqual([
      [
        JSON.stringify(
          { name: "User One", email: "one@example.com", team: "Team One", organizationId: "org-1", balance: 4, balanceScope: "organization" },
          null,
          2,
        ),
      ],
    ])
  })

  test("reports the personal account when organizations exist but none is selected", async () => {
    const { lines } = await capture({
      json: true,
      read: async () => ({
        state: { state: "signed_in" },
        profile: { email: "one@example.com", name: null },
        context: { profile: { organizations } },
      }),
    })

    expect(lines).toEqual([
      [
        JSON.stringify(
          { name: null, email: "one@example.com", team: "Personal", organizationId: null, balance: 0, balanceScope: "personal" },
          null,
          2,
        ),
      ],
    ])
  })

  test("treats an empty organization list as personal", () => {
    expect(payload({ profile: { email: "one@example.com", organizations: [] }, balance: null })).toEqual({
      name: null,
      email: "one@example.com",
      team: "Personal",
      organizationId: null,
      balance: 0,
    })
  })

  test("falls back to the organization id for an empty organization name", () => {
    expect(
      payload({
        profile: { email: "one@example.com", organizations: [{ id: "org-1", name: "", role: "admin" }] },
        balance: null,
        organizationId: "org-1",
      }).team,
    ).toBe("org-1")
  })

  test("keeps the stored organization id when the organization list omits it", async () => {
    const { lines } = await capture({
      json: true,
      read: async () => ({
        state: { state: "signed_in" },
        profile: { email: "one@example.com", name: "User One" },
        organization: "org-9",
        context: { profile: { organizations } },
      }),
    })

    expect(lines).toEqual([
      [
        JSON.stringify(
          { name: "User One", email: "one@example.com", team: "org-9", organizationId: "org-9", balance: 0, balanceScope: "personal" },
          null,
          2,
        ),
      ],
    ])
  })

  test("uses the locked organization name when the profile list is absent", async () => {
    const { lines } = await capture({
      json: true,
      read: async () => ({
        state: { state: "signed_in" },
        profile: { email: "one@example.com", name: "User One" },
        organization: "org-1",
        context: {
          state: {
            status: "available",
            lockedOrganizationId: "org-1",
            lockedOrganization: { name: "Locked Team", status: "available" },
          },
        },
      }),
    })

    expect(lines).toEqual([
      [
        JSON.stringify(
          { name: "User One", email: "one@example.com", team: "Locked Team", organizationId: "org-1", balance: 0, balanceScope: "personal" },
          null,
          2,
        ),
      ],
    ])
  })

  test("reports a rate-limited account state", async () => {
    const { errors, codes } = await failing(async () => ({
      state: { state: "failed", reason: "rate_limited" },
    }))

    expect(errors).toEqual(["Kilo is rate-limiting profile reads. Retry shortly."])
    expect(codes).toEqual([1])
  })

  test("reports a rate-limited profile read", async () => {
    const { errors, codes } = await failing(async () => {
      throw new AccountError("Kilo token service could not complete the request", "rate_limited", 42)
    })

    expect(errors).toEqual(["Kilo is rate-limiting profile reads. Retry in 42 seconds."])
    expect(codes).toEqual([1])
  })

  test("reports a busy account store", async () => {
    const { errors, codes } = await failing(async () => {
      throw new AccountError("Another Kilo account operation is running", "account_busy")
    })

    expect(errors).toEqual(["Another Kilo account operation is running. Try again shortly."])
    expect(codes).toEqual([1])
  })

  test("reports an unavailable profile read", async () => {
    const { errors, codes } = await failing(async () => {
      throw new AccountError("Kilo token service could not complete the request", "unavailable")
    })

    expect(errors).toEqual(["Kilo profile is temporarily unavailable. Check your connection and try again."])
    expect(codes).toEqual([1])
  })

  test("reports an aborted profile read as temporarily unavailable", async () => {
    const { errors, codes } = await failing(async () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError")
    })

    expect(errors).toEqual(["Kilo profile is temporarily unavailable. Check your connection and try again."])
    expect(codes).toEqual([1])
  })

  test("advises signing out before signing in again for an inactive session", async () => {
    const { errors, codes } = await failing(async () => {
      throw new AccountError("Kilo sign-in is inactive", "inactive")
    })

    expect(errors).toEqual([
      "Your Kilo sign-in is inactive. Run `kilo account logout`, then `kilo account login`.",
    ])
    expect(codes).toEqual([1])
  })

  test("advises signing out before signing in again for a mismatched account", async () => {
    const { errors, codes } = await failing(async () => {
      throw new AccountError("Unexpected Kilo profile identity", "account_mismatch")
    })

    expect(errors).toEqual([
      "Kilo could not confirm the signed-in account. Run `kilo account logout`, then `kilo account login`.",
    ])
    expect(codes).toEqual([1])
  })

  test(
    "aborts before a blocked account store read settles",
    async () => {
      const pending: LocalAccount = <T>() => Promise.withResolvers<T>().promise
      const account = managedAccount(pending, () => "fixture-version")
      const controller = new AbortController()
      controller.abort()

      const error = await account.profile(false, controller.signal).then(
        () => undefined,
        (failure: unknown) => failure,
      )

      expect(error).toBeDefined()
    },
    1_000,
  )
})
