import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const serviceAccounts = fs.readFileSync(
  path.join(root, "pages/collaborate/teams/service-accounts.md"),
  "utf8",
)
const accessSection =
  serviceAccounts.match(/## Access and limits[\s\S]*?(?=\n## )/)?.[0] ?? ""

describe("service accounts documentation", () => {
  it("documents default inference access and MCP scope opt-in", () => {
    expect(accessSection).toContain("`kilo-gateway:inference`")
    expect(accessSection).toContain("`kilo-mcp:catalog.read`")
    expect(accessSection).toContain("`kilo-mcp:catalog.invoke`")
    expect(accessSection).toContain("`https://mcp.kiloapps.io/mcp`")
    expect(accessSection).toContain("`extra_claims.scope`")
    expect(accessSection).toContain("ID-JAG")
    expect(accessSection).toContain("`client_credentials`")
  })

  it("keeps restricted flows limited to inference", () => {
    expect(serviceAccounts).toContain(
      "Third-party OAuth 2.1, RFC 8693 workload OIDC token exchange, and `kilo_bot_...` API keys remain limited to `kilo-gateway:inference`.",
    )
    expect(serviceAccounts).not.toContain("**Inference-only access:**")
    expect(serviceAccounts).not.toContain("exchange it for an inference token")
  })

  it("documents the extra_claims.scope allowlist behavior", () => {
    expect(serviceAccounts).toContain(
      "Once `extra_claims.scope` names any Kilo workload or MCP scope, it acts as an allowlist across all of them",
    )
    expect(serviceAccounts).toContain(
      "Policies without `extra_claims.scope`, or with only non-Kilo customer-defined values, authorize only `kilo-gateway:inference`.",
    )
  })
})
