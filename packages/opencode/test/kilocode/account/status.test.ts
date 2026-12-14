import { describe, expect, test } from "bun:test"
import type { ClientContextResult } from "@kilocode/kilo-gateway"
import { formatAccountStatus, readAccountStatus } from "../../../src/kilocode/account/status"
import type { Grant } from "../../../src/kilocode/account/uts"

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

  test("shows the selected organization name and ID from the profile list", () => {
    expect(
      formatAccountStatus({
        binary: "kilo",
        selectedOrg: ORG_ID,
        context: availableContext({
          organizations: [{ id: ORG_ID, name: "Anaconda", role: "member" }],
        }),
      }),
    ).toBe(`Signed in to Kilo\nSelected organization: Anaconda (${ORG_ID})`)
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

  test("names the required organization ID when locked and unselected", () => {
    expect(
      formatAccountStatus({
        binary: "kilo",
        context: availableContext({
          hasPersonalAccount: false,
          locked: { id: LOCKED_ID, name: "Required Org", status: "available" },
        }),
      }),
    ).toBe(
      `Signed in to Kilo\nSelected organization: none (personal account disabled; run \`kilo account select-organization ${LOCKED_ID}\`)`,
    )
  })

  test("reports blocked access when a locked organization is blocked and unselected", () => {
    expect(
      formatAccountStatus({
        binary: "kilo",
        context: availableContext({
          hasPersonalAccount: false,
          locked: { id: LOCKED_ID, name: "Required Org", status: "access_blocked" },
        }),
      }),
    ).toBe("Signed in to Kilo\nSelected organization: none (access to the required Kilo organization is blocked)")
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
