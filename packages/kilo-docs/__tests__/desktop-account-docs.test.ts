import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const read = (file: string) => fs.readFileSync(path.join(root, "pages/desktop", file), "utf8")

describe("desktop account documentation", () => {
  it("documents the onboarding organization authorization gate", () => {
    const quickstart = read("quickstart.md")

    expect(quickstart).toContain(
      "Sign-in isn't complete until the account profile loads and organization access is ready.",
    )
    expect(quickstart).toContain(
      "**Continue** is held while organization authorization is required, organization access is blocked, organization context is unavailable, or organization loading fails",
    )
    expect(quickstart).toContain("Kilo prompts you to authorize it")
    expect(quickstart).toContain("shows a blocked access message")
    expect(quickstart).toContain("If Kilo can't load your organization context, select **Retry**")
    expect(quickstart).toContain("**Skip** remains available while authorization isn't ready")
  })

  it("documents account selection, policy locks, authorization, and recovery states", () => {
    const general = read("settings/general.md")

    expect(general).toContain("lists **Personal Account** only when personal access is enabled")
    expect(general).toContain("Each organization entry shows your role in that organization.")
    expect(general).toContain("the selector becomes disabled")
    expect(general).toContain("Locked organization matching is case-insensitive.")
    expect(general).toContain("**Select an organization**")
    expect(general).toContain("blocked access message")
    expect(general).toContain("**Unavailable account**")
    expect(general).toContain("**Unavailable organization context**")
    expect(general).toContain("**Open Browser** link")
    expect(general).toContain("confirmation code with copy controls")
    expect(general).toContain("a countdown")
    const start = general.indexOf("### Organization policy and account access")
    const end = general.indexOf("\n## Appearance", start)
    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)
    const accessSection = general.slice(start, end)

    expect(accessSection).toContain("**Cancel** to stop the switch")
    expect(accessSection).toContain("offers **Retry** for retryable errors")
    expect(general).toContain("Non-retryable errors")
    expect(general).toContain("profile-load failure with **Retry**")
    expect(general).toContain("**Sign out** to recover")
  })
})
