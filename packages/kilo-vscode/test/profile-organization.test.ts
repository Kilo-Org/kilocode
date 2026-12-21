import { describe, expect, test } from "bun:test"
import type { ProfileData } from "../webview-ui/src/v2/profile-account"
import {
  createOrganizationSwitch,
  pendingLoginOrganization,
  PERSONAL_SELECTION,
  type OrganizationSwitchHost,
} from "../webview-ui/src/v2/profile-organization"

const org = "11111111-2222-3333-4444-555555555555"
const previous = "66666666-7777-8888-9999-000000000000"

function shown(organizationID: string | null): ProfileData {
  return {
    profile: {
      email: "user@example.test",
      name: "Test User",
      organizations: [
        { id: org, name: "Acme" },
        { id: previous, name: "Previous Org" },
      ],
      hasPersonalAccount: true,
      organizationID,
      ...(organizationID === previous ? { organizationName: "Previous Org" } : {}),
      accountVersion: "v1",
    },
    balance: null,
    kiloPass: null,
  }
}

const completed = { status: "completed" as const }

function fixture(
  start: OrganizationSwitchHost["start"],
  from: string | null = null,
  complete: OrganizationSwitchHost["complete"] = async () => ({}),
) {
  const persisted: (string | null)[] = []
  const names: (string | undefined)[] = []
  const opened: string[] = []
  const abandoned: string[] = []
  let current = shown(from)
  const host: OrganizationSwitchHost = {
    data: () => current,
    sync: async () => {},
    report: () => {},
    signingOut: () => false,
    disposed: () => false,
    start,
    complete,
    abandon: (attemptID) => abandoned.push(attemptID),
    open: (url) => opened.push(url),
    persist: (organizationID, organizationName) => {
      persisted.push(organizationID)
      names.push(organizationName)
    },
  }
  return {
    persisted,
    names,
    opened,
    abandoned,
    switcher: createOrganizationSwitch(host),
    show: (organizationID: string | null) => {
      current = shown(organizationID)
    },
  }
}

describe("organization switch outcomes", () => {
  test("a denial reverts to the current organization, persists nothing, and never retries", async () => {
    let calls = 0
    const { persisted, switcher } = fixture(async () => {
      calls++
      throw { type: "failed", message: "Kilo could not authorize this account for the selected organization." }
    })
    await switcher.switchTo(org)
    expect(calls).toBe(1)
    expect(persisted).toEqual([])
    const phase = switcher.state()
    expect(phase.kind).toBe("failed")
    if (phase.kind === "failed") {
      expect(phase.origin).toBe(PERSONAL_SELECTION)
      expect(phase.target).toBe("org:" + org)
    }
    // No background retry fires after settling: the only way forward is the explicit Retry in the view.
    await Promise.resolve()
    expect(calls).toBe(1)
  })

  test("a confirmed switch persists the workspace organization exactly once", async () => {
    let calls = 0
    const { persisted, switcher } = fixture(async () => {
      calls++
      return completed
    })
    await switcher.switchTo(org)
    expect(calls).toBe(1)
    expect(persisted).toEqual([org])
    expect(switcher.state().kind).toBe("idle")
  })

  test("a confirmed switch persists the new organization's name, never the previously shown one", async () => {
    const { persisted, names, switcher } = fixture(async () => completed, previous)
    await switcher.switchTo(org)
    expect(persisted).toEqual([org])
    expect(names).toEqual(["Acme"])
  })

  test("an unlisted target never inherits the previously shown organization's name", async () => {
    const unlisted = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
    const { persisted, names, switcher } = fixture(async () => completed, previous)
    await switcher.switchTo(unlisted)
    expect(persisted).toEqual([unlisted])
    expect(names).toEqual([undefined])
  })

  test("a switch to Personal persists no organization name", async () => {
    const { persisted, names, switcher } = fixture(async () => completed, previous)
    await switcher.switchTo(null)
    expect(persisted).toEqual([null])
    expect(names).toEqual([undefined])
  })

  test("cancelling an in-flight switch persists nothing and returns to idle", async () => {
    const pending = Promise.withResolvers<typeof completed>()
    let calls = 0
    const { persisted, switcher } = fixture(async () => {
      calls++
      return pending.promise
    })
    const switching = switcher.switchTo(org)
    expect(switcher.state().kind).toBe("switching")
    switcher.cancel()
    pending.resolve(completed)
    await switching
    expect(calls).toBe(1)
    expect(persisted).toEqual([])
    expect(switcher.state().kind).toBe("idle")
  })
})

describe("organization device challenge", () => {
  const challenge = {
    status: "pending" as const,
    attemptID: "attempt-1",
    kind: "device" as const,
    url: "https://issuer.example.test/device",
    completeUrl: "https://issuer.example.test/device#user_code=ABCD-EFGH",
    code: "ABCD-EFGH",
    expiresAt: Date.now() + 600_000,
  }

  test("opens the prefilled page in the user's browser, shows the code, and persists the approved switch", async () => {
    const approval = Promise.withResolvers<unknown>()
    const completions: string[] = []
    const waiting = Promise.withResolvers<void>()
    const { persisted, opened, switcher } = fixture(async () => challenge, null, async ({ attemptID }) => {
      completions.push(attemptID)
      waiting.resolve()
      return approval.promise
    })
    const switching = switcher.switchTo(org)
    await waiting.promise
    expect(opened).toEqual([challenge.completeUrl])
    const phase = switcher.state()
    expect(phase.kind).toBe("challenge")
    if (phase.kind === "challenge") {
      expect(phase.code).toBe("ABCD-EFGH")
      expect(phase.attemptID).toBe("attempt-1")
      expect(phase.target).toBe("org:" + org)
    }
    expect(completions).toEqual(["attempt-1"])
    approval.resolve({})
    await switching
    expect(persisted).toEqual([org])
    expect(switcher.state().kind).toBe("idle")
  })

  test("without a prefilled URL the verification page opens", async () => {
    const { opened, switcher } = fixture(async () => ({ ...challenge, completeUrl: undefined }))
    await switcher.switchTo(org)
    expect(opened).toEqual([challenge.url])
  })

  test("cancel abandons the attempt, aborts the wait, and keeps the current account", async () => {
    let aborted = false
    const waiting = Promise.withResolvers<void>()
    const { persisted, abandoned, switcher } = fixture(async () => challenge, null, ({ signal }) => {
      waiting.resolve()
      const wait = Promise.withResolvers<unknown>()
      signal?.addEventListener("abort", () => {
        aborted = true
        wait.reject(new DOMException("aborted", "AbortError"))
      })
      return wait.promise
    })
    const switching = switcher.switchTo(org)
    await waiting.promise
    expect(switcher.state().kind).toBe("challenge")
    switcher.cancel()
    await switching
    expect(abandoned).toEqual(["attempt-1"])
    expect(aborted).toBe(true)
    expect(persisted).toEqual([])
    expect(switcher.state().kind).toBe("idle")
  })

  test("a challenge returned after cancel is abandoned and never shown", async () => {
    const started = Promise.withResolvers<typeof challenge>()
    const { abandoned, opened, switcher } = fixture(() => started.promise)
    const switching = switcher.switchTo(org)
    switcher.cancel()
    started.resolve(challenge)
    await switching
    expect(abandoned).toEqual(["attempt-1"])
    expect(opened).toEqual([])
    expect(switcher.state().kind).toBe("idle")
  })

  test("a refused approval shows the server's actionable message and offers Retry", async () => {
    const message =
      "Could not open your browser to confirm the organization change. Retry or run `kilo account select-organization <id> --device`."
    const { persisted, switcher } = fixture(async () => challenge, null, async () => {
      throw { type: "failed", message, data: { reason: "browser_unavailable" } }
    })
    await switcher.switchTo(org)
    expect(persisted).toEqual([])
    const phase = switcher.state()
    expect(phase.kind).toBe("failed")
    if (phase.kind === "failed") expect(phase.message).toBe(message)
  })

  test("a transport failure never leaks raw text: the view falls back to its own copy", async () => {
    const { switcher } = fixture(async () => {
      throw new Error("502 Bad Gateway <html>")
    })
    await switcher.switchTo(org)
    const phase = switcher.state()
    expect(phase.kind).toBe("failed")
    if (phase.kind === "failed") expect(phase.message).toBe("")
  })
})

describe("pendingLoginOrganization", () => {
  const orgA = "11111111-aaaa-3333-bbbb-555555555555"
  const orgB = "22222222-cccc-3333-dddd-666666666666"
  const data = (organizationID: string | null) => ({
    profile: {
      email: "a@example.test",
      organizations: [{ id: orgA, name: "Acme" }],
      hasPersonalAccount: true,
      organizationID,
      accountVersion: "v1",
    },
    balance: null,
    kiloPass: null,
  })
  const signedIn = (pendingOrganizationID?: string) => ({
    authenticated: true,
    organizationID: null,
    server: "uts",
    uts: { state: "signed_in" as const, displayName: "A", version: "v1", ...(pendingOrganizationID ? { pendingOrganizationID } : {}) },
  })

  test("returns the pending SSO organization only when Personal is active and the profile offers it", () => {
    expect(pendingLoginOrganization(data(null), signedIn(orgA))).toBe(orgA)
    expect(pendingLoginOrganization(data(orgA), signedIn(orgA))).toBeUndefined()
    expect(pendingLoginOrganization(data(null), signedIn(orgB))).toBeUndefined()
    expect(pendingLoginOrganization(data(null), signedIn())).toBeUndefined()
    expect(pendingLoginOrganization(data(null), undefined)).toBeUndefined()
  })
})
