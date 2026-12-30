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

  it("documents the Integrations sidebar summary", () => {
    const page = read()

    expect(page).toContain(
      "- **Integrations** - Connect GitHub, GitLab, Bitbucket Cloud, Slack, Linear, and DoltHub for organization workflows, plus Discord when installed.",
    )
  })

  it("documents the Providers tab filters", () => {
    const page = read()

    expect(page).toContain(
      "- Filter the **Providers** tab further by **No training**, **ZDR**, **Requires**, and **Headquarters**",
    )
    expect(page).not.toContain("**No training**, **ZDR**, **Region**, and **Headquarters**")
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

    expect(usage).toContain(
      "- **Enterprise organizations** - See the **Overview**, **Feature adoption**, and **AI usage** tabs.",
    )
    expect(usage).toContain("- **Non-Enterprise organizations** - See a single **Usage** tab.")
    expect(usage).toContain("- **Compute charges** - A separate tab")
    expect(usage).toContain("kept distinct from model inference")
    expect(usage).toContain("- **Spend alerts** - A separate tab")
    expect(usage).toContain("additional tabs")
    expect(usage).not.toContain(
      "Compute usage** - Cloud Agent compute usage appears in its own dashboard section",
    )

    expect(usage).toContain("### Filters & Controls")
    expect(usage).toContain("- **Scope** - Choose which usage data to view")
    expect(usage).toContain("- **Period** - Choose the time period")
    expect(usage).toContain("**Accounts**, **Cost Basis**, and **Filters** are also available")
    expect(usage).toContain("sidebar drawer")

    expect(usage).toContain("- **My Usage**")
    expect(usage).toContain("shown by name")
    expect(usage).toContain("- **Child organizations**")
    expect(usage).toContain("- **All Organizations**")
    expect(usage).toContain("**Personal**, individual organizations, and **All Usage**")
    expect(usage).not.toContain("- **Page organization**")

    expect(usage).toContain("- **Today**")
    expect(usage).toContain("- **Yesterday**")
    expect(usage).toContain("- **Past Week**")
    expect(usage).toContain("- **Past Month**")
    expect(usage).toContain("- **Past Year**")
    expect(usage).not.toContain("- **All** - Complete usage history")

    expect(usage).toContain("**Summary cards**")
    expect(usage).toContain("**Cost**")
    expect(usage).toContain("**Requests**")
    expect(usage).toContain("**Avg Cost / Req**")
    expect(usage).toContain("**Tokens**")
    expect(usage).toContain("**Active Users** (only for organization-wide views)")
    expect(usage).toContain("**Trends** chart")
    expect(usage).toContain("**Features**")
    expect(usage).toContain("**Models**")
    expect(usage).toContain("**Projects**")
    expect(usage).toContain("for organization-wide scopes, **Users**")
    expect(usage).toContain("**Detailed Breakdown** table")
    expect(usage).toContain("**Download CSV**")
    expect(usage).not.toContain("**Export CSV**")
    expect(usage).not.toContain("Detailed usage table")
    expect(usage).not.toContain("By Day")
    expect(usage).not.toContain("By Model & Day")

    expect(usage).toContain(
      "Owners and Billing Managers can view organization-wide usage",
    )
    expect(usage).toContain("Admins and Members only see their own usage")
    expect(usage).not.toContain("Members can view team usage data")
  })
})

describe("team analytics usage documentation", () => {
  it("documents the current usage controls and role access", () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
    const analytics = fs.readFileSync(path.join(root, "pages/collaborate/teams/analytics.md"), "utf8")

    expect(analytics).toContain("- **Cost**")
    expect(analytics).toContain("- **Requests**")
    expect(analytics).toContain("- **Avg Cost / Req**")
    expect(analytics).toContain("- **Tokens**")
    expect(analytics).toContain("- **Active Users**")
    expect(analytics).not.toContain("Total Spent")
    expect(analytics).not.toContain("Avg Cost per Request")

    expect(analytics).toContain("## Usage Tabs")
    expect(analytics).toContain("- **Enterprise organizations**")
    expect(analytics).toContain("- **Non-Enterprise organizations**")
    expect(analytics).toContain("- **Compute charges** - A separate tab")
    expect(analytics).toContain("- **Spend alerts** - A separate tab")
    expect(analytics).toContain("## Filters & Controls")

    expect(analytics).toContain("- **My Usage**")
    expect(analytics).toContain("- **Organization name**")
    expect(analytics).not.toContain("- **Page organization**")
    expect(analytics).toContain("- **Child organizations**")
    expect(analytics).toContain("- **All Organizations**")
    expect(analytics).not.toContain("Only my usage")

    expect(analytics).toContain("- **Today**")
    expect(analytics).toContain("- **Yesterday**")
    expect(analytics).toContain("- **Past Week**")
    expect(analytics).toContain("- **Past Month**")
    expect(analytics).toContain("- **Past Year**")
    expect(analytics).not.toContain("**All** - Complete usage history")

    expect(analytics).toContain("**Trends** chart")
    expect(analytics).toContain("**Features**")
    expect(analytics).toContain("**Models**")
    expect(analytics).toContain("**Projects**")
    expect(analytics).toContain("for organization-wide scopes, **Users**")
    expect(analytics).toContain("**Detailed Breakdown** table")
    expect(analytics).toContain("**Download CSV**")
    expect(analytics).not.toContain("**Export CSV**")
    expect(analytics).not.toContain("Detailed usage table")
    expect(analytics).toContain("**Compute charges** tab")
    expect(analytics).not.toContain("own section of the dashboard")
    expect(analytics).not.toContain("By Day View")
    expect(analytics).not.toContain("By Model & Day View")

    expect(analytics).toContain(
      "Owners and Billing Managers can view organization-wide usage",
    )
    expect(analytics).toContain("Admins and Members only see their own usage")
  })

  it("keeps cost-controls usage documentation aligned with current controls and roles", () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
    const costControls = fs.readFileSync(
      path.join(root, "pages/getting-started/cost-controls-and-usage-safeguards.md"),
      "utf8",
    )

    expect(costControls).toContain("selected scope and time period (today, yesterday, past week, month, or year)")
    expect(costControls).toContain("broken down by features, models, projects, and users")
    expect(costControls).toContain(
      "**Owners**, **Admins**, and **Billing Managers** can view per-user usage data",
    )
    expect(costControls).not.toContain("past week, month, year, or all time")
    expect(costControls).not.toContain("broken down by day, by model and day, or by project")
    expect(costControls).not.toContain("visible to Owners and Admins")
    expect(costControls).not.toContain("breakdown by day, model, and project")
  })
})
