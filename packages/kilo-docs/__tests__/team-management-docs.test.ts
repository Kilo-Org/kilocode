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
})
