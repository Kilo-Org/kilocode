import { describe, expect, test } from "bun:test"
import type { ProfileData } from "../webview-ui/src/v2/profile-account"
import {
  createOrganizationSwitch,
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

function fixture(set: OrganizationSwitchHost["set"], from: string | null = null) {
  const persisted: (string | null)[] = []
  const names: (string | undefined)[] = []
  let current = shown(from)
  const host: OrganizationSwitchHost = {
    data: () => current,
    sync: async () => {},
    report: () => {},
    signingOut: () => false,
    disposed: () => false,
    set,
    persist: (organizationID, organizationName) => {
      persisted.push(organizationID)
      names.push(organizationName)
    },
  }
  return {
    persisted,
    names,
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
      return {}
    })
    await switcher.switchTo(org)
    expect(calls).toBe(1)
    expect(persisted).toEqual([org])
    expect(switcher.state().kind).toBe("idle")
  })

  test("a confirmed switch persists the new organization's name, never the previously shown one", async () => {
    const { persisted, names, switcher } = fixture(async () => ({}), previous)
    await switcher.switchTo(org)
    expect(persisted).toEqual([org])
    expect(names).toEqual(["Acme"])
  })

  test("an unlisted target never inherits the previously shown organization's name", async () => {
    const unlisted = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
    const { persisted, names, switcher } = fixture(async () => ({}), previous)
    await switcher.switchTo(unlisted)
    expect(persisted).toEqual([unlisted])
    expect(names).toEqual([undefined])
  })

  test("a switch to Personal persists no organization name", async () => {
    const { persisted, names, switcher } = fixture(async () => ({}), previous)
    await switcher.switchTo(null)
    expect(persisted).toEqual([null])
    expect(names).toEqual([undefined])
  })

  test("cancelling an in-flight switch persists nothing and returns to idle", async () => {
    const pending = Promise.withResolvers<unknown>()
    let calls = 0
    const { persisted, switcher } = fixture(async () => {
      calls++
      return pending.promise
    })
    const switching = switcher.switchTo(org)
    expect(switcher.state().kind).toBe("switching")
    switcher.cancel()
    pending.resolve({})
    await switching
    expect(calls).toBe(1)
    expect(persisted).toEqual([])
    expect(switcher.state().kind).toBe("idle")
  })
})
