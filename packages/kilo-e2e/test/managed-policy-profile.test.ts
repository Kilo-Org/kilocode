import { describe, expect, test } from "bun:test"
import {
  CUSTOMER_PILOT_PROFILE,
  CUSTOMER_PILOT_PROFILE_ID,
  MANAGED_POLICY_PROFILES,
  resolveProfile,
} from "../src/managed-policy/profile"
import { managedPolicyCatalog, ZSH_SCENARIO_SELECTORS } from "../src/managed-policy/scenarios"
import { selectScenarios } from "../src/managed-policy/selector"

const EXPECTED_SELECTORS = [
  "BIN-04-ask",
  "BIN-24-org-manual-approval",
  "BIN-03-local-ask-org-allow",
  "CUS-01-git-allow",
  "CUS-02-get-content-strictest-ask",
]

describe("managed policy profiles", () => {
  test("resolves the deterministic customer pilot profile", () => {
    const profile = resolveProfile(CUSTOMER_PILOT_PROFILE_ID)
    expect(profile).toBe(CUSTOMER_PILOT_PROFILE)
    expect(profile.selectors).toEqual(EXPECTED_SELECTORS)
    expect(new Set(profile.selectors).size).toBe(profile.selectors.length)
    expect(MANAGED_POLICY_PROFILES.some((item) => item.id === CUSTOMER_PILOT_PROFILE_ID)).toBe(true)
  })

  test("rejects unknown profile names with the available list", () => {
    expect(() => resolveProfile("customer-release")).toThrow('Unknown managed policy profile "customer-release"')
    expect(() => resolveProfile("customer-release")).toThrow('Use one of: "customer-pilot".')
  })

  test("profile selectors resolve one-to-one in the VS Code catalog", () => {
    const catalog = managedPolicyCatalog({ vscode: true })
    const selected = selectScenarios(catalog, [...CUSTOMER_PILOT_PROFILE.selectors])
    expect(selected.map((row) => row.id).sort()).toEqual([...EXPECTED_SELECTORS].sort())
    expect(
      CUSTOMER_PILOT_PROFILE.selectors.every((selector) => catalog.filter((row) => row.id === selector).length === 1),
    ).toBe(true)
  })

  test("keeps the full matrix as the unfiltered default and zsh matrix unchanged", () => {
    const catalog = managedPolicyCatalog({ vscode: true })
    expect(managedPolicyCatalog()).toHaveLength(102)
    expect(catalog).toHaveLength(106)
    expect(selectScenarios(catalog, [])).toHaveLength(106)
    const zsh = catalog.filter((row) =>
      ZSH_SCENARIO_SELECTORS.some(
        (token) => token === row.id || token === row.group || (token.endsWith("-") && row.id.startsWith(token)),
      ),
    )
    expect(zsh).toHaveLength(11)
  })
})
