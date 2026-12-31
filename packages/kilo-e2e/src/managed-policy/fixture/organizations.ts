import type { FixtureState } from "./state"
import { organizationID, secondOrganizationID } from "./workspace"

export function organizationList(state: FixtureState) {
  return state.options.multiOrganization
    ? [
        { id: organizationID, name: "Managed Policy E2E", role: "member" },
        { id: secondOrganizationID, name: "Managed Policy Second Org", role: "member" },
      ]
    : [{ id: organizationID, name: "Managed Policy E2E", role: "member" }]
}

export function knownOrganizations(state: FixtureState) {
  return new Set(organizationList(state).map((item) => item.id.toLowerCase()))
}
