import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const mobile = fs.readFileSync(path.join(root, "pages/code-with-ai/platforms/mobile.md"), "utf8")

describe("mobile feature documentation", () => {
  it("documents the Chat tab entry point", () => {
    expect(mobile).toContain("## Chat tab")
    expect(mobile).toContain("The signed-in **Chat** tab is the entry point for a chat outside an agent session.")
    expect(mobile).not.toContain("Quick Chat can connect to remote")
  })

  it("documents SSH hosts, keys, known hosts, snippets, encrypted backups, SFTP, port forwards, and terminals", () => {
    expect(mobile).toContain("## SSH and terminals")
    expect(mobile).toContain("**Hosts** — add, edit, and delete SSH hosts")
    expect(mobile).toContain("import hosts from your SSH config")
    expect(mobile).toContain("**Keys** — add, inspect, and remove the SSH keys")
    expect(mobile).toContain("**Known hosts** — the app records host keys when you connect")
    expect(mobile).toContain("**Snippets** — save commands as snippets")
    expect(mobile).toContain("**Encrypted backups** — export your hosts, keys, snippets, and known hosts")
    expect(mobile).toContain("protected by a passphrase")
    expect(mobile).toContain("**SFTP** — browse a host's remote files")
    expect(mobile).toContain("**Port forwards** — create local or remote port forwards")
    expect(mobile).toContain("**Terminals** — open terminals on your device and on connected hosts")
    expect(mobile).toContain("**Cloud Agent sandbox terminals** — while a Cloud Agent session is running")
  })

  it("documents Agent briefs, schedules, notifications, and paid AI summaries", () => {
    expect(mobile).toContain("## Agent briefs")
    expect(mobile).toContain("**Home card** — Home shows the latest brief")
    expect(mobile).toContain("**Brief history and detail**")
    expect(mobile).toContain("briefs are kept for 30 days")
    expect(mobile).toContain("**Schedules, windows, and contexts**")
    expect(mobile).toContain("stored per context")
    expect(mobile).toContain("**Notifications** — turn delivery notifications on or off for each schedule")
    expect(mobile).toContain("**Paid AI summaries** — AI-generated summaries are opt-in and use Kilo credits")
    expect(mobile).toContain("credit cost and expected duration")
    expect(mobile).toContain("time and spend safeguards")
  })

  it("documents native Security Agent screens and role gates", () => {
    expect(mobile).toContain("## Security Agent")
    expect(mobile).toContain("**Scope** — use the scope picker")
    expect(mobile).toContain("**Dashboard** — shows your current security posture")
    expect(mobile).toContain("**Findings** — filter by repository, severity, and outcome")
    expect(mobile).toContain("**Details**, **Analysis**, and **Remediation** views")
    expect(mobile).toContain("manually dismissing a finding requires a reason")
    expect(mobile).toContain("organization owners, admins, and billing managers can change settings")
    expect(mobile).toContain("**Audit reports** — choose a reporting period")
    expect(mobile).toContain("**Repositories**")
    expect(mobile).toContain("**Models & analysis**")
    expect(mobile).toContain("**Automation**")
    expect(mobile).toContain("**Notifications**")
    expect(mobile).toContain("**SLA**")
  })

  it("documents Account and Preferences screens and notification categories", () => {
    expect(mobile).toContain("**Passkeys** — add and remove the passkeys registered to your account")
    expect(mobile).toContain("**Device sessions** — review the sessions signed in to your account")
    expect(mobile).toContain("**Reports** — review the reports you have submitted")
    expect(mobile).toContain("report receipt screen shows the report and lets you appeal once")
    expect(mobile).toContain("## Preferences")
    expect(mobile).toContain("**General** — biometric app lock")
    expect(mobile).toContain("**Voice input** — on-device or gateway transcription")
    expect(mobile).toContain("Open **Profile > Preferences > Notifications** to choose notification categories")
    expect(mobile).toContain("preview how each notification looks")
    expect(mobile).toContain("**Notification history** lists recent notifications")
    expect(mobile).toContain("**Spend alerts**")
    expect(mobile).not.toContain("The app has no screen for choosing them")
  })
})
