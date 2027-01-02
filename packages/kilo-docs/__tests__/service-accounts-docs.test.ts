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
const oauth = fs.readFileSync(path.join(root, "pages/gateway/oauth.md"), "utf8")
const setupAuthentication = fs.readFileSync(
  path.join(root, "pages/getting-started/setup-authentication.md"),
  "utf8",
)
const oauthServiceAccountsSection =
  oauth.match(/## Organization Service Accounts[\s\S]*?(?=\n## )/)?.[0] ?? ""

const credentialFlowsSection =
  serviceAccounts.match(/## Credential flows[\s\S]*?(?=\n### )/)?.[0] ?? ""

describe("service accounts documentation", () => {
  it("lists all five credential flows in the summary table", () => {
    const tableFlows = [
      "Third-party OAuth 2.1",
      "Workload OIDC token exchange",
      "Identity Assertion JWT Authorization Grant (ID-JAG)",
      "IdP-federated `client_credentials`",
      "Service-Account API keys (`kilo_bot_...`)",
    ]
    let previousIndex = -1
    for (const flow of tableFlows) {
      const index = credentialFlowsSection.indexOf(`| ${flow} |`)
      expect(index).toBeGreaterThan(previousIndex)
      previousIndex = index
    }
  })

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

  it("keeps the OAuth reference consistent about Service Account MCP scopes", () => {
    expect(oauthServiceAccountsSection).toContain("`kilo-mcp:catalog.read`")
    expect(oauthServiceAccountsSection).toContain("`kilo-mcp:catalog.invoke`")
    expect(oauthServiceAccountsSection).toContain("`https://mcp.kiloapps.io/mcp`")
    expect(oauthServiceAccountsSection).toContain("`extra_claims.scope`")
    expect(oauthServiceAccountsSection).toContain("`client_credentials`")
    expect(oauthServiceAccountsSection).not.toContain("**Inference-only access:**")
    expect(oauthServiceAccountsSection).toContain(
      "Third-party OAuth 2.1, RFC 8693 workload OIDC token exchange, and `kilo_bot_...` API keys remain limited to `kilo-gateway:inference`.",
    )
  })

  it("documents all Identity Provider Preset entries", () => {
    const presets = [
      "GitHub Actions",
      "GitLab CI",
      "Google Cloud / GKE",
      "AWS EKS / Kubernetes",
      "CircleCI",
      "Bitbucket Pipelines",
      "Azure / Entra ID",
      "Vercel",
      "Terraform Cloud",
      "Custom HTTPS OIDC Issuer",
    ]
    for (const preset of presets) {
      expect(serviceAccounts).toContain(`| ${preset} |`)
    }
    expect(serviceAccounts).toContain("`https://token.actions.githubusercontent.com`")
    expect(serviceAccounts).toContain("`https://gitlab.com`")
    expect(serviceAccounts).toContain("`https://accounts.google.com`")
    expect(serviceAccounts).toContain("`https://app.terraform.io`")
    expect(serviceAccounts).toContain("`repository_id` and `repository_owner_id`")
    expect(serviceAccounts).toContain("`project_id` and `namespace_id`")
    expect(serviceAccounts).toContain("`email`")
    expect(serviceAccounts).toContain("`tid`")
    expect(serviceAccounts).toContain("`terraform_organization_id`")
  })

  it("documents bot key flagging on creator removal or demotion", () => {
    for (const page of [serviceAccounts, oauth, setupAuthentication]) {
      expect(page).toContain("legacy unbound keys")
      expect(page).toContain(
        "If the creator of an unbound organization bot key leaves the organization or is demoted from Owner or Admin, the key is flagged and stops after a 7-day grace window unless an organization Owner or Admin keeps it.",
      )
      expect(page).toContain(
        "Bot keys bound to a Service Account survive their creator's departure or demotion.",
      )
    }
  })

  it("documents multi-tenant issuer pinning rules on both pages", () => {
    for (const section of [serviceAccounts, oauthServiceAccountsSection]) {
      expect(section).toContain("`https://token.actions.githubusercontent.com`")
      expect(section).toContain("`repo:<owner>/<repo>:`")
      expect(section).toContain("`repo:<owner>@<owner-id>/<repo>@<repo-id>:`")
      expect(section).toContain("digits-only `repository_id` and `repository_owner_id`")
      expect(section).toContain("`https://gitlab.com`")
      expect(section).toContain("`project_path:<group>/<project>:ref_type:`")
      expect(section).toContain("digits-only `project_id` and `namespace_id`")
      expect(section).toContain("`https://accounts.google.com`")
      expect(section).toContain("exact 10–30 digit numeric subject ID with no wildcards")
      expect(section).toContain("`https://app.terraform.io`")
      expect(section).toContain("`organization:<org>:`")
      expect(section).toContain("non-empty `terraform_organization_id`")
      expect(section).toContain("not required to be numeric")
    }
  })
})
