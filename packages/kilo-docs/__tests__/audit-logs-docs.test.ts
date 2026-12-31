import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const auditLogs = fs.readFileSync(
  path.join(root, "pages/collaborate/enterprise/audit-logs.md"),
  "utf8",
)
const auditLogsAccess =
  auditLogs.match(/^Audit logs are available only to .*$/m)?.[0] ?? ""
const mobile = fs.readFileSync(path.join(root, "pages/code-with-ai/platforms/mobile.md"), "utf8")

describe("audit logs documentation", () => {
  it("documents audit logs as an Enterprise feature limited to Owners on Enterprise plans", () => {
    expect(auditLogs).toContain("Audit Logs are an Enterprise feature.")
    expect(auditLogsAccess).toContain(
      "Audit logs are available only to **Owners** on Enterprise plans.",
    )
    expect(auditLogsAccess).toContain(
      "On the web **Audit Logs** page, Owners can view and filter logs.",
    )
  })

  it("documents mobile and API audit log access as owner-only and read-only", () => {
    expect(auditLogsAccess).toContain(
      "In the [mobile app](/docs/code-with-ai/platforms/mobile#organization-management) and through the audit logs API, Owners can read logs read-only.",
    )
    expect(auditLogsAccess).not.toContain("Admins")
    expect(auditLogsAccess).not.toContain("Billing Managers")
  })

  it("documents the mobile audit log as owner-only on Enterprise plans", () => {
    expect(mobile).toContain(
      "**Audit log** — a native read-only list of organization events with paging, shown only to Owners on Enterprise plans.",
    )
    expect(mobile).not.toContain("shown to Owners, Admins, and Billing Managers")
  })
})
