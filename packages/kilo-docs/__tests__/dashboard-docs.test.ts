import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const read = () => fs.readFileSync(path.join(root, "pages/collaborate/teams/dashboard.md"), "utf8")

describe("dashboard organization overview documentation", () => {
  it("documents every live overview card in one list", () => {
    const page = read()
    const start = page.indexOf("### Organization overview cards")
    const end = page.indexOf("\n## Usage and analytics", start)

    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)

    const overview = page.slice(start, end)
    const labels = [
      "Organization Information",
      "Members",
      "Seat Usage",
      "Sub-organizations",
      "Data Collection Policy",
      "Providers and models",
      "AI Guardrails",
      "Browser control",
      "Local session sync",
      "Kilo Pass Usage",
      "Active KiloClaws",
      "Single Sign-On",
      "Email preferences",
      "Support",
    ]

    for (const label of labels) {
      expect(overview).toContain(`- **${label}**`)
    }

    expect(overview).toContain("organization name and company domain")
    expect(overview).toContain("credit balance")
    expect(overview).toContain("buy credits")
    expect(overview).toContain("review payments")
    expect(overview).toContain("low-balance alerts")

    expect(overview).toContain("active members and pending invitations")
    expect(overview).toContain("**Invite Member** appears for Owners, Admins, and Billing Managers")
    expect(overview).toContain("Billing Managers can invite Members only")

    expect(overview).toContain("**Browser control** - Shows browser access and allowed origins")
    expect(overview).toContain("seats used and your plan's seat allocation")

    expect(overview).not.toContain("Quick actions")
  })

  it("documents plan and role visibility for overview cards", () => {
    const page = read()
    const start = page.indexOf("### Organization overview cards")
    const end = page.indexOf("\n## Usage and analytics", start)
    const overview = page.slice(start, end)

    expect(overview).toContain("**Organization Information** (Owners, Admins, and Billing Managers)")
    expect(overview).toContain(
      "**Sub-organizations** (Owners, Admins, and Billing Managers; parent organizations with sub-organizations)",
    )
    expect(overview).toContain("**Data Collection Policy** (Teams)")
    expect(overview).toContain(
      "**Providers and models** (eligible plans other than Teams) - Review provider and model access. Owners and Admins can edit; Members and Billing Managers have read-only access.",
    )
    expect(overview).toContain(
      "**AI Guardrails** (Owners and Admins; appears when AI guardrails are enabled for the organization)",
    )
    expect(overview).toContain("**Local session sync** (Owners and Admins; appears when available)")
    expect(overview).toContain("**Kilo Pass Usage** (Owners, Admins, and Billing Managers)")
    expect(overview).toContain("**Active KiloClaws** (Owners, Admins, and Billing Managers)")
    expect(overview).toContain("**Single Sign-On** (Enterprise only)")
    expect(overview).toContain(
      "**Email preferences** (Owners and Admins) - Configure low-balance alert email preferences",
    )
  })
})
