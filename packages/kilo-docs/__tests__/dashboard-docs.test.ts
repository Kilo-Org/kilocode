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
    expect(overview).toContain("auto top-up status")
    expect(overview).toContain("expiring credits")
    expect(overview).toContain("**Buy More Credits**")
    expect(overview).toContain("**View Payments**")
    expect(overview).toContain("low-balance alerts")

    expect(overview).toContain("active members and pending invitations")
    expect(overview).toContain("**Invite Member** appears for Owners, Admins, and Billing Managers")
    expect(overview).toContain("Billing Managers can invite Members only")

    expect(overview).toContain("**Manage Subscription**")
    expect(overview).toContain("**Manage sub-organizations**")
    expect(overview).toContain("**Set up sub-organizations**")
    expect(overview).toContain("**Configure guardrails**")
    expect(overview).toContain("**Set up SSO**")
    expect(overview).toContain("only Owners can set up SSO")

    expect(overview).toContain(
      "**Data Collection Policy** selector to choose **Kilo default**, **Allow data collection**, or **Deny data collection**",
    )
    expect(overview).not.toContain("extension's setting")

    expect(overview).toContain("**Browser control**")
    expect(overview).toContain(
      "Choose **Allow**, **Bundled browser only**, or **Off**. Allowed origins are saved separately. Only Owners and Admins can edit these settings.",
    )
    expect(overview).not.toContain("Shows browser access and allowed origins")
    expect(overview).toContain("seats used and your plan's seat allocation")

    expect(overview).not.toContain("Quick actions")
  })

  it("documents plan and role visibility for overview cards", () => {
    const page = read()
    const start = page.indexOf("### Organization overview cards")
    const end = page.indexOf("\n## Usage and analytics", start)
    const overview = page.slice(start, end)

    expect(overview).toContain("**Organization Information** (Owners, Admins, and Billing Managers)")
    expect(overview).toContain("**Sub-organizations** (Owners, Admins, and Billing Managers)")
    expect(overview).toContain(
      "**Data Collection Policy** (Teams only) - Use the **Data Collection Policy** selector to choose **Kilo default**, **Allow data collection**, or **Deny data collection**. Owners and Admins can edit; other roles have read-only access.",
    )
    expect(overview).toContain("**Browser control** - Choose **Allow**, **Bundled browser only**, or **Off**")
    expect(overview).toContain("Only Owners and Admins can edit these settings.")
    expect(overview).toContain("**Seat Usage**")
    expect(overview).toContain("**Manage Subscription** to change seats or billing")
    expect(overview).toContain("**Manage Subscription** to manage the Kilo Pass plan")
    expect(overview).toContain("**Single Sign-On** (Enterprise only)")
    expect(overview).toContain("only Owners can set up SSO")
    expect(overview).toContain(
      "**Providers and models** (Enterprise only) - Review provider and model access. Owners and Admins can edit; Members and Billing Managers have read-only access.",
    )
    expect(overview).toContain(
      "**AI Guardrails** (Owners and Admins; appears when AI guardrails are enabled for the organization) - Select **Configure guardrails** to view and edit AI guardrail settings.",
    )
    expect(overview).toContain(
      "**Sub-organizations** (Owners, Admins, and Billing Managers) - Select **Manage sub-organizations** to manage people, usage, credits, models, and permissions across business units, or **Set up sub-organizations** to create one.",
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

describe("dashboard usage documentation", () => {
  it("documents current usage controls and role access", () => {
    const page = read()
    const start = page.indexOf("## Usage and analytics")
    const end = page.indexOf("\n## Billing and invoices", start)

    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)

    const usage = page.slice(start, end)

    expect(usage).toContain("- **Cost**")
    expect(usage).toContain("- **Requests**")
    expect(usage).toContain("- **Avg Cost / Req**")
    expect(usage).toContain("- **Tokens**")
    expect(usage).toContain("- **Active Users**")

    expect(usage).toContain("- **My Usage**")
    expect(usage).toContain("- **Page organization**")
    expect(usage).toContain("- **Child organizations**")
    expect(usage).toContain("- **All Organizations**")
    expect(usage).not.toContain("Only my usage")

    expect(usage).toContain("- **Today**")
    expect(usage).toContain("- **Yesterday**")
    expect(usage).toContain("- **Past Week**")
    expect(usage).toContain("- **Past Month**")
    expect(usage).toContain("- **Past Year**")
    expect(usage).not.toContain("- **All** - Complete usage history")

    expect(usage).toContain("**Trends** chart")
    expect(usage).toContain("**Features**")
    expect(usage).toContain("**Models**")
    expect(usage).toContain("**Projects**")
    expect(usage).toContain("**Users**")
    expect(usage).toContain("**Export CSV**")
    expect(usage).not.toContain("By Day")
    expect(usage).not.toContain("By Model & Day")

    expect(usage).toContain(
      "Owners and Billing Managers can view organization-wide usage",
    )
    expect(usage).toContain("Members and Admins only see their own usage")
    expect(usage).not.toContain("Members can view team usage data")
  })
})
