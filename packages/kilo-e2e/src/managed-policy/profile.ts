export type ManagedPolicyProfile = {
  id: string
  description: string
  selectors: readonly string[]
}

export const CUSTOMER_PILOT_PROFILE_ID = "customer-pilot"

/** Deterministic release-gate subset of the shared catalog; the full matrix stays the default. */
export const CUSTOMER_PILOT_PROFILE = {
  id: CUSTOMER_PILOT_PROFILE_ID,
  description:
    "VS Code pilot release gate: managed ask, organization-disabled automatic replies, local ask under organization allow, exact Git pattern allow, and All OS plus Windows Get-Content strictest-wins ask",
  selectors: [
    "BIN-04-ask",
    "BIN-24-org-manual-approval",
    "BIN-03-local-ask-org-allow",
    "CUS-01-git-allow",
    "CUS-02-get-content-strictest-ask",
  ],
} as const satisfies ManagedPolicyProfile

export const MANAGED_POLICY_PROFILES = [CUSTOMER_PILOT_PROFILE] as const

export function resolveProfile(id: string): ManagedPolicyProfile {
  const profile = MANAGED_POLICY_PROFILES.find((item) => item.id === id)
  if (!profile) {
    const names = MANAGED_POLICY_PROFILES.map((item) => `"${item.id}"`).join(", ")
    throw new Error(`Unknown managed policy profile "${id}". Use one of: ${names}.`)
  }
  return profile
}
