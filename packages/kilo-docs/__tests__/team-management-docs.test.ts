import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const teamManagement = fs.readFileSync(
  path.join(root, "pages/collaborate/teams/team-management.md"),
  "utf8",
)
const memberRow =
  teamManagement.match(/^\| \*\*Member\*\* \|.*$/m)?.[0] ?? ""
const orgCustomModes = fs.readFileSync(
  path.join(root, "pages/collaborate/teams/custom-modes-org.md"),
  "utf8",
)

describe("team management documentation", () => {
  it("keeps the four documented roles in the role table", () => {
    for (const role of ["Owner", "Admin", "Billing Manager", "Member"]) {
      expect(teamManagement).toContain(`| **${role}** |`)
    }
  })

  it("limits Member usage dashboard access to their own usage data", () => {
    expect(memberRow).toContain("Standard usage access to the Kilo Code extension")
    expect(memberRow).toContain(
      "their own usage data in the [usage dashboard](/docs/collaborate/teams/analytics)",
    )
    expect(memberRow).not.toContain("/docs/collaborate/teams/analytics.md")
    expect(memberRow).not.toMatch(/team[- ]wide|organization-wide|team usage data/i)
  })

  it("states that organization members can create custom modes", () => {
    expect(orgCustomModes).toContain(
      "organization members can extend these by creating **Custom Modes**",
    )
    expect(orgCustomModes).not.toMatch(/\bAdmins and Owners can extend these\b/)
  })

  it("preserves Organization Auto route editing restriction to Owners and Admins", () => {
    expect(orgCustomModes).toContain(
      "Only Owners and Admins can edit routes for Enterprise organizations where Organization Auto is available",
    )
  })

  it("documents the current profile navigation and member removal flow", () => {
    expect(teamManagement).toContain(
      "**Your Organizations**, and select **View details**",
    )
    expect(teamManagement).toContain("**Select Edit member** next to the member")
    expect(teamManagement).toContain("**Click Delete**, then **Confirm**")
    expect(teamManagement).not.toContain("**Navigate to Organization Tab**")
    expect(teamManagement).not.toContain("Click \"Remove\" button")
    expect(teamManagement).not.toContain("Organization tab")
  })

  it("keeps the sub-organization invite rule out of the SSO-enforced section", () => {
    const ssoStart = teamManagement.indexOf("### SSO-Enforced Organizations")
    const removingStart = teamManagement.indexOf("## Removing Team Members")
    expect(ssoStart).toBeGreaterThan(-1)
    expect(removingStart).toBeGreaterThan(ssoStart)
    const ssoSection = teamManagement.slice(ssoStart, removingStart)
    const inviteRule =
      "Inviting a member to a sub-organization requires that the invitee is a current human member of the live parent organization, both when the invitation is created and when it is accepted."
    expect(ssoSection).not.toContain(
      "Inviting a member to a sub-organization requires",
    )
    expect(teamManagement).toContain(inviteRule)
    expect(teamManagement.split(inviteRule)).toHaveLength(2)
  })

  it("documents assigning parent-organization members to child teams", () => {
    const sectionStart = teamManagement.indexOf(
      "## Assigning Members to Child Teams",
    )
    const removingStart = teamManagement.indexOf("## Removing Team Members")
    expect(sectionStart).toBeGreaterThan(-1)
    expect(removingStart).toBeGreaterThan(sectionStart)
    const section = teamManagement.slice(sectionStart, removingStart)

    expect(section).toContain("parent organization's Organization page")
    expect(section).toContain("**Active members** row")
    expect(section).toContain("**Select Edit member**")
    expect(section).toContain("**Under Child teams**")
    expect(section).toContain("direct child teams")
    expect(section).toContain("Owners, Admins, and Billing Managers")
    expect(section).toContain("Members cannot assign child teams")
    expect(section).toContain(
      "adds them to each selected child team as a **Member**",
    )
    expect(section).toContain(
      "without changing their parent-organization membership or role",
    )
    expect(section).toContain(
      "Existing elevated child-team memberships (**Owner**, **Admin**, or **Billing Manager**) are locked",
    )
    expect(section).toContain("Manage those memberships in the child team itself")
    expect(section).toContain(
      "Plain **Member** child-team assignments can be added or removed",
    )
    expect(section).toContain(
      "requires an available seat when that child team enforces seat capacity",
    )
    expect(section).toContain("Changes apply immediately")
  })
})
