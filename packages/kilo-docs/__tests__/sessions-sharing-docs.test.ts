import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const page = fs.readFileSync(path.join(root, "pages/collaborate/sessions-sharing.md"), "utf8")

describe("sessions and sharing documentation", () => {
  it("documents the current web and mobile navigation to sessions", () => {
    expect(page).toContain("**Cloud** → **Sessions** in the web sidebar")
    expect(page).toContain("**Agents** tab on mobile")
  })

  it("places the mobile Copy link action in the Context usage sheet", () => {
    expect(page).toContain("open the **Context usage** sheet from the session header and use **Copy link** there")
  })

  it("does not claim that reopening the share dialog shows an existing link", () => {
    expect(page).not.toContain("copy the link that is already displayed")
    expect(page).toContain("Reopening the share dialog does not show the previous link URL")
  })
})
