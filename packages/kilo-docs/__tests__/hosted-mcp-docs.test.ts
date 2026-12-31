import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const pagePath = "pages/automate/mcp/kilo-mcp-server.md"
const page = fs.readFileSync(path.join(root, pagePath), "utf8")
const overview = fs.readFileSync(path.join(root, "pages/automate/mcp/overview.md"), "utf8")
const whatIsMcp = fs.readFileSync(path.join(root, "pages/automate/mcp/what-is-mcp.md"), "utf8")
const nav = fs.readFileSync(path.join(root, "lib/nav/automate.ts"), "utf8")

describe("hosted Kilo MCP server documentation", () => {
  it("documents the hosted endpoint, header, and OAuth scopes", () => {
    expect(page).toContain("https://mcp.kiloapps.io/mcp")
    expect(page).toContain("POST-only")
    expect(page).toContain("`x-kilocode-organizationid`")
    expect(page).toContain("`kilo-mcp:catalog.read`")
    expect(page).toContain("`kilo-mcp:catalog.invoke`")
    expect(page).toContain("`kilo-mcp:cloud-agent.pending-interactions.read`")
  })

  it("documents the public discovery endpoints and media types", () => {
    expect(page).toContain("https://mcp.kiloapps.io/mcp/server-card")
    expect(page).toContain("application/mcp-server-card+json")
    expect(page).toContain("https://mcp.kiloapps.io/.well-known/ai-catalog.json")
    expect(page).toContain("application/ai-catalog+json")
    expect(page).toContain("app.kilo.ai")
    expect(page).toContain("https://mcp.kiloapps.io/.well-known/oauth-protected-resource/mcp")
    expect(page).toContain("RFC 9728")
  })

  it("documents the catalog tools and workflow", () => {
    for (const tool of [
      "`search`",
      "`call`",
      "`kilo_search`",
      "`kilo_call`",
      "`send_feedback`",
      "`call_protected`",
      "`submit_otp`",
    ]) {
      expect(page).toContain(tool)
    }
    expect(page).toContain("input schema")
    expect(page).toContain("`query`")
    expect(page).toContain("`mutation`")
    expect(page).toContain("Admin-only")
  })

  it("links the page from the MCP overview, What is MCP, and navigation", () => {
    expect(overview).toContain("/docs/automate/mcp/kilo-mcp-server")
    expect(whatIsMcp).toContain("/docs/automate/mcp/kilo-mcp-server")
    expect(nav).toContain('href: "/automate/mcp/kilo-mcp-server"')
  })
})
