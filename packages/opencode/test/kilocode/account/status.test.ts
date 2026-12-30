import { describe, expect, test } from "bun:test"
import type { ClientContextResult } from "@kilocode/kilo-gateway"
import { formatAccountStatus, formatKeyStatus, readAccountStatus } from "../../../src/kilocode/account/status"
import { AccountError, type Grant } from "../../../src/kilocode/account/uts"

const ORG_ID = "11111111-1111-4111-8111-111111111111"
const LOCKED_ID = "22222222-2222-4222-8222-222222222222"

const grant: Grant = {
  sub: "synthetic-sub",
  sid: "33333333-3333-4333-8333-333333333333",
  key: "synthetic-key",
  refresh: "kilo_rt_synthetic",
}

function availableContext(overrides: {
  hasPersonalAccount?: boolean
  organizations?: { id: string; name: string; role: string }[]
  locked?: { id: string; name: string; status: "available" | "access_blocked" }
}): ClientContextResult {
  const enrolled = (overrides.organizations ?? []).map((item) => ({ id: item.id, managed: true }))
  return {
    state: overrides.locked
      ? {
          status: "available",
          hasPersonalAccount: overrides.hasPersonalAccount ?? false,
          organizations: enrolled,
          lockedOrganizationId: overrides.locked.id,
          lockedOrganization: { name: overrides.locked.name, status: overrides.locked.status },
        }
      : {
          status: "available",
          hasPersonalAccount: overrides.hasPersonalAccount ?? true,
          organizations: enrolled,
          lockedOrganizationId: null,
        },
    profile: {
      email: "user@example.invalid",
      organizations: overrides.organizations,
    },
    account: grant.sub,
    expiresAt: Date.now() + 60_000,
  }
}

describe("formatAccountStatus", () => {
  test("distinguishes the signed-in account from Personal when no organization is selected", () => {
    expect(
      formatAccountStatus({
        binary: "kilo",
        context: availableContext({ hasPersonalAccount: true }),
      }),
    ).toBe("Signed in to Kilo\nSelected account: Personal")
  })

  test("shows the selected organization name and ID from the profile list, preserving Unicode", () => {
    expect(
      formatAccountStatus({
        binary: "kilo",
        selectedOrg: ORG_ID,
        context: availableContext({
          organizations: [{ id: ORG_ID, name: "Anaconda — Šćekić", role: "member" }],
        }),
      }),
    ).toBe(`Signed in to Kilo\nSelected organization: Anaconda — Šćekić (${ORG_ID})`)
  })

  test("resolves the selected organization name from a locked organization when omitted from profile", () => {
    expect(
      formatAccountStatus({
        binary: "kilo",
        selectedOrg: LOCKED_ID,
        context: availableContext({
          locked: { id: LOCKED_ID, name: "Required Org", status: "available" },
        }),
      }),
    ).toBe(`Signed in to Kilo\nSelected organization: Required Org (${LOCKED_ID})`)
  })

  test("strips terminal escapes, newlines, and control characters from both organization name sources", () => {
    const profileOutput = formatAccountStatus({
      binary: "kilo",
      selectedOrg: ORG_ID,
      context: availableContext({
        organizations: [
          {
            id: ORG_ID,
            name: "\u001b[31mEvil\u001b[0m\r\nSigned in to: Fake\u001b]0;title\u0007\u0085Org",
            role: "member",
          },
        ],
      }),
    })
    expect(profileOutput).toBe(`Signed in to Kilo\nSelected organization: Evil Signed in to: FakeOrg (${ORG_ID})`)
    expect(profileOutput.split("\n")).toHaveLength(2)

    const lockedOutput = formatAccountStatus({
      binary: "kilo",
      selectedOrg: LOCKED_ID,
      context: availableContext({
        locked: { id: LOCKED_ID, name: "\u001b[2J\u202eLocked\u2028Org\u2066\u0000", status: "available" },
      }),
    })
    expect(lockedOutput).toBe(`Signed in to Kilo\nSelected organization: Locked Org (${LOCKED_ID})`)
    expect(lockedOutput.split("\n")).toHaveLength(2)

    expect(
      formatAccountStatus({
        binary: "kilo",
        selectedOrg: ORG_ID,
        context: availableContext({
          organizations: [{ id: ORG_ID, name: "\u001b[31m\r\n\u0007\u001b[0m", role: "member" }],
        }),
      }),
    ).toBe(`Signed in to Kilo\nSelected organization: ${ORG_ID}`)
  })

  test("falls back to the selected organization ID when context is absent or has no name", () => {
    expect(formatAccountStatus({ binary: "kilo", selectedOrg: ORG_ID })).toBe(
      `Signed in to Kilo\nSelected organization: ${ORG_ID}`,
    )
    expect(
      formatAccountStatus({
        binary: "kilo",
        selectedOrg: ORG_ID,
        context: availableContext({
          organizations: [{ id: ORG_ID, name: "   ", role: "member" }],
        }),
      }),
    ).toBe(`Signed in to Kilo\nSelected organization: ${ORG_ID}`)
  })

  test("reports no selected organization when personal account access is disabled", () => {
    expect(
      formatAccountStatus({
        binary: "kilo",
        context: availableContext({ hasPersonalAccount: false }),
      }),
    ).toBe(
      "Signed in to Kilo\nSelected organization: none (personal account disabled; run `kilo account select-organization <id>`)",
    )
  })

  test("honors a required organization lock even when hasPersonalAccount is true", () => {
    expect(
      formatAccountStatus({
        binary: "kilo",
        context: availableContext({
          hasPersonalAccount: true,
          locked: { id: LOCKED_ID, name: "Required Org", status: "available" },
        }),
      }),
    ).toBe(
      `Signed in to Kilo\nSelected organization: none (required organization: Required Org (${LOCKED_ID}); run \`kilo account select-organization ${LOCKED_ID}\`)`,
    )

    expect(
      formatAccountStatus({
        binary: "kilo",
        context: availableContext({
          hasPersonalAccount: true,
          locked: { id: LOCKED_ID, name: "Required Org", status: "access_blocked" },
        }),
      }),
    ).toBe("Signed in to Kilo\nSelected organization: none (access to the required Kilo organization is blocked)")
  })

  test("reports fixed local copy for organization lock conflicts and locked_elsewhere instead of server error text", () => {
    const conflictOutput = formatAccountStatus({
      binary: "kilo",
      context: {
        state: {
          status: "conflict",
          reason: "lock_conflict",
          message: "raw server detail that must not be echoed",
        },
        expiresAt: Date.now() + 60_000,
      },
    })
    expect(conflictOutput).toBe(
      "Signed in to Kilo\nSelected organization: none (multiple organizations restrict this account; contact an organization administrator)",
    )
    expect(conflictOutput).not.toContain("raw server detail")

    const elsewhereOutput = formatAccountStatus({
      binary: "kilo",
      context: {
        state: {
          status: "locked_elsewhere",
          reason: "locked_elsewhere",
          message: "raw server detail that must not be echoed",
        },
        expiresAt: Date.now() + 60_000,
      },
    })
    expect(elsewhereOutput).toBe(
      "Signed in to Kilo\nSelected organization: none (this account is restricted to an organization not available here)",
    )
    expect(elsewhereOutput).not.toContain("raw server detail")
  })

  test("does not claim Personal when account context is unavailable", () => {
    expect(formatAccountStatus({ binary: "kilo" })).toBe(
      "Signed in to Kilo\nSelected organization: none (account context unavailable)",
    )
    expect(
      formatAccountStatus({
        binary: "kilo",
        context: {
          state: { status: "unavailable", reason: "context_unavailable", message: "down" },
          expiresAt: Date.now() + 60_000,
        },
      }),
    ).toBe("Signed in to Kilo\nSelected organization: none (account context unavailable)")
  })

  test("surfaces a required or blocked lock when a stale organization is saved", () => {
    expect(
      formatAccountStatus({
        binary: "kilo",
        selectedOrg: ORG_ID,
        context: availableContext({
          organizations: [{ id: ORG_ID, name: "Old Org", role: "member" }],
          locked: { id: LOCKED_ID, name: "Required Org", status: "available" },
        }),
      }),
    ).toBe(
      `Signed in to Kilo\nSelected organization: Old Org (${ORG_ID}) (required organization: Required Org (${LOCKED_ID}); run \`kilo account select-organization ${LOCKED_ID}\`)`,
    )

    expect(
      formatAccountStatus({
        binary: "kilo",
        selectedOrg: LOCKED_ID,
        context: availableContext({
          locked: { id: LOCKED_ID, name: "Required Org", status: "access_blocked" },
        }),
      }),
    ).toBe(
      `Signed in to Kilo\nSelected organization: ${LOCKED_ID} (access to the required Kilo organization is blocked)`,
    )
  })
})

describe("readAccountStatus", () => {
  test("fails when the account grant is inactive without calling readContext", async () => {
    let contextCalls = 0
    await expect(
      readAccountStatus({
        grant,
        selectedOrg: ORG_ID,
        binary: "kilo",
        checkActive: async () => false,
        readContext: async () => {
          contextCalls++
          return availableContext({})
        },
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("Kilo sign-in is inactive; run kilo account logout before signing in again")
    expect(contextCalls).toBe(0)
  })

  test("falls back to the organization ID when readContext fails transiently", async () => {
    const output = await readAccountStatus({
      grant,
      selectedOrg: ORG_ID,
      binary: "kilo",
      checkActive: async () => true,
      readContext: async () => {
        throw new Error("profile unavailable")
      },
      signal: new AbortController().signal,
    })
    expect(output).toBe(`Signed in to Kilo\nSelected organization: ${ORG_ID}`)
  })

  test("propagates issuer inactivity, credential_rejected, and identity/binding mismatches", async () => {
    await expect(
      readAccountStatus({
        grant,
        selectedOrg: ORG_ID,
        binary: "kilo",
        checkActive: async () => true,
        readContext: async () => {
          throw new AccountError("Kilo sign-in is inactive; run account logout before signing in again", "inactive")
        },
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("Kilo sign-in is inactive; run kilo account logout before signing in again")

    await expect(
      readAccountStatus({
        grant,
        selectedOrg: ORG_ID,
        binary: "kilo",
        checkActive: async () => true,
        readContext: async () => {
          throw new AccountError("Unexpected Kilo profile identity", "account_mismatch")
        },
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("Unexpected Kilo profile identity")

    await expect(
      readAccountStatus({
        grant,
        binary: "kilo",
        checkActive: async () => true,
        readContext: async () => {
          throw new AccountError("Unexpected Kilo grant binding")
        },
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("Unexpected Kilo grant binding")

    let checks = 0
    await expect(
      readAccountStatus({
        grant,
        selectedOrg: ORG_ID,
        binary: "kilo",
        checkActive: async () => ++checks === 1,
        readContext: async () => ({
          state: { status: "unavailable", reason: "credential_rejected", message: "rejected" },
          expiresAt: Date.now() + 60_000,
        }),
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("Kilo sign-in is inactive; run kilo account logout before signing in again")
    expect(checks).toBe(2)

    const stillActive = await readAccountStatus({
      grant,
      selectedOrg: ORG_ID,
      binary: "kilo",
      checkActive: async () => true,
      readContext: async () => ({
        state: { status: "unavailable", reason: "credential_rejected", message: "rejected" },
        expiresAt: Date.now() + 60_000,
      }),
      signal: new AbortController().signal,
    })
    expect(stillActive).toBe(`Signed in to Kilo\nSelected organization: ${ORG_ID}`)
  })

  test("propagates caller cancellation from readContext", async () => {
    const cancel = new AbortController()
    await expect(
      readAccountStatus({
        grant,
        selectedOrg: ORG_ID,
        binary: "kilo",
        checkActive: async () => true,
        readContext: async (_g, sig) => {
          cancel.abort(new Error("cancelled"))
          sig.throwIfAborted()
          return availableContext({})
        },
        signal: cancel.signal,
      }),
    ).rejects.toThrow("cancelled")
  })
})

describe("formatKeyStatus", () => {
  const PAT = "kilo_pat_SECRETsecretSECRETKW4w"

  test("names the key, masked, with its kind", () => {
    expect(
      formatKeyStatus({
        kind: "key",
        value: PAT,
        type: "personal access token",
        base: "https://ai-gateway.kilo.ai/api/v1",
      }),
    ).toBe("Using: Kilo API key from KILO_API_KEY (kilo_pat_…KW4w, personal access token)")
  })

  test("names the custom endpoint host for a proxy", () => {
    expect(formatKeyStatus({ kind: "proxy", value: "placeholder-123", base: "http://127.0.0.1:8787/api/v1" })).toBe(
      "Using: KILO_API_KEY with a custom Kilo endpoint (127.0.0.1:8787)",
    )
  })

  test("marks a signed-in account as not in use", () => {
    expect(
      formatKeyStatus(
        { kind: "key", value: PAT, type: "bot key", base: "https://ai-gateway.kilo.ai/api/v1" },
        "user@example.invalid",
      ),
    ).toBe(
      "Using: Kilo API key from KILO_API_KEY (kilo_pat_…KW4w, bot key)\nNot in use: signed-in account user@example.invalid (KILO_API_KEY takes precedence)",
    )
  })
})
