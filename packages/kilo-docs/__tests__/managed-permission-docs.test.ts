import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const read = (file: string) => fs.readFileSync(path.join(root, "pages", file), "utf8")

const groups = () => read("collaborate/enterprise/groups.md")
const vscode = () => read("code-with-ai/platforms/vscode/index.md")
const agent = () => read("customize/agent-permissions.md")
const safeguards = () => read("getting-started/cost-controls-and-usage-safeguards.md")

function anchors(markdown: string) {
  return [...markdown.matchAll(/^#{2,4}\s+(.+)$/gm)].map((match) =>
    match[1].replace(/[?/]/g, "").replace(/\s+/g, "-").toLowerCase(),
  )
}

describe("managed permission documentation", () => {
  it("keeps Enterprise Groups canonical and links member guidance", () => {
    const enterprise = groups()
    const editor = vscode()
    const local = agent()

    expect(enterprise).toContain("[Organization-managed permissions](/docs/code-with-ai/platforms/vscode#organization-managed-permissions)")
    expect(enterprise).toContain("[Agent Permissions](/docs/customize/agent-permissions)")
    expect(editor).toContain("## Organization-managed permissions")
    expect(editor).toContain("[managed permission policies](/docs/collaborate/enterprise/groups#managed-permission-policies)")
    expect(local).toContain("[Managed permission policies](/docs/collaborate/enterprise/groups#managed-permission-policies)")
    expect(local).toContain("[Organization-managed permissions](/docs/code-with-ai/platforms/vscode#organization-managed-permissions)")

    expect(anchors(enterprise)).toContain("managed-permission-policies")
    expect(anchors(editor)).toContain("organization-managed-permissions")
    expect(anchors(editor)).not.toContain("managed-permission-policies")
  })

  it("documents supported clients and the Cloud Agents limitation", () => {
    const enterprise = groups()

    expect(enterprise).toContain("**VS Code extension**, **Kilo CLI/TUI**, and **JetBrains plugin**")
    expect(enterprise).toContain("**Cloud Agents** are not covered by managed permission policies")
    expect(enterprise).toContain("unsupported policy schema version fails closed")
  })

  it("explains restrict-only allow, strictest-wins composition, and OS additions", () => {
    const enterprise = groups()

    expect(enterprise).toContain("**restrict-only ceilings**")
    expect(enterprise).toContain("It does **not** force execution or turn on auto-approval")
    expect(enterprise).toContain("**strictest wins**")
    expect(enterprise).toContain("**All OS** baseline")
    expect(enterprise).toContain("An OS-specific **allow** cannot weaken an All OS **ask** or **deny**")
    expect(enterprise).toContain("`tools.edit`")
    expect(enterprise).toContain("Get-Content *")
    expect(enterprise).toContain("**Disable auto-approve**")
    expect(enterprise).toContain("**Block other organizations and personal profiles**")
  })

  it("distinguishes Cloud-resolved layers from runtime decisions and diagnostics", () => {
    const enterprise = groups()

    expect(enterprise).toContain("Cloud does not evaluate commands or tool calls")
    expect(enterprise).toContain("Core evaluates rules within each layer")
    expect(enterprise).toContain("**Cloud-resolved input to Core**")
    expect(enterprise).toContain("not a final runtime command decision")
    expect(enterprise).toContain("organization-default and group policy source names and kinds")
    expect(enterprise).toContain("anonymous resolved permission layers")
    expect(enterprise).toContain("effective Client Configuration")
    expect(enterprise).toContain("policy revision")
  })

  it("documents MCP, shell, and startup boundaries with a sanitized matrix", () => {
    const enterprise = groups()
    const local = agent()

    for (const page of [enterprise, local]) {
      expect(page).toContain("direct MCP tool calls, MCP resource tools, and MCP calls made from code mode")
      expect(page).toContain("network-egress")
      expect(page).toContain("local stdio servers")
      expect(page).toContain("shell startup files")
      expect(page).toContain("member-defined aliases and functions")
      expect(page).toContain("independent endpoint management, MDM, or sandbox controls")
      expect(page).toContain("customer-grade shell isolation")
    }

    expect(enterprise).toContain("An organization **allow** does not bypass stricter local approval or denial")
    expect(local).toContain("Organization `allow` does not bypass a stricter local `ask` or `deny`")
    expect(enterprise).toContain("Managed MCP policy controls tool-call permission only")
    expect(enterprise).toContain("does not provide network-egress control")
    expect(enterprise).toContain("The examples are illustrative, not an organization's real configuration.")
    expect(enterprise).not.toMatch(/\b(?:CUS|BIN|RL|CFG)-\d+/)

    const matrix = enterprise.slice(enterprise.indexOf("### Pilot test matrix"))
    expect(matrix).toContain("| Area | Scenario | Expected decision |")
    expect(matrix).toContain("| Tool |")
    expect(matrix).toContain("| File |")
    expect(matrix).toContain("| Shell |")
    expect(matrix).toContain("| MCP |")
    expect(matrix).toContain("| Shell startup |")
  })

  it("documents runtime auto-approve eligibility, policy blocks, and exclusions", () => {
    const page = safeguards()

    expect(page).toContain("only eligible pending permission prompts are approved automatically")
    expect(page).toContain("The state stays synced across the sidebar and open Kilo tabs.")
    expect(page).toContain("Organization-policy approval requests")
    expect(page).toContain("Organization-managed manual approvals")
    expect(page).toContain("Organization-disabled automatic approval is never bypassed.")
    expect(page).toContain("Your organization requires manual approvals. Your saved setting is unchanged.")
    expect(page).toContain("Unverifiable permission policies")
    expect(page).toContain("Auto-approve is unavailable until the permission policy can be verified.")
    expect(page).toContain("Your saved preference is unchanged.")
    expect(page).toContain("Sandbox escalation prompts and skill shell requests")
    expect(page).toContain("are excluded from automatic approval")
    expect(page).toContain(
      "[Organization-managed permissions](/docs/code-with-ai/platforms/vscode#organization-managed-permissions)",
    )
  })

  it("documents VS Code member approval, manual-approval, and recovery behavior", () => {
    const editor = vscode()

    expect(editor).toContain("Your organization requires a one-time approval for this action.")
    expect(editor).toContain("Only **Allow once** and **Deny** are available")
    expect(editor).toContain("Your organization requires manual approvals. Your saved setting is unchanged.")
    expect(editor).toContain("Your organization has disabled automatic approval, so this action needs your approval.")
    expect(editor).toContain("Local asks under organization allow")
    expect(editor).toContain("No forced auto-approval")
    expect(editor).toContain("Run `/reload` from the prompt")
    expect(editor).toContain("Organization permission policy changed before execution. Retry the operation for a new authorization.")
    expect(editor).toContain("Organization permission policy is unavailable.")
    expect(editor).toContain("Update Kilo to use this organization's permission policy.")
    expect(editor).toContain("Your organization does not allow unrestricted mode.")
  })
})
