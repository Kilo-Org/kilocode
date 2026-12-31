import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const read = (file: string) => fs.readFileSync(path.join(root, "pages", file), "utf8")

const groups = () => read("collaborate/enterprise/groups.md")
const vscode = () => read("code-with-ai/platforms/vscode/index.md")
const jetbrains = () => read("code-with-ai/platforms/jetbrains.md")
const agent = () => read("customize/agent-permissions.md")
const safeguards = () => read("getting-started/cost-controls-and-usage-safeguards.md")

function anchors(markdown: string) {
  return [...markdown.matchAll(/^#{2,4}\s+(.+)$/gm)].map((match) =>
    match[1].replace(/[?/]/g, "").replace(/\s+/g, "-").toLowerCase(),
  )
}

function images(markdown: string) {
  return [...markdown.matchAll(/\{% image\s+([\s\S]*?)%\}/g)].map((match) => {
    const attrs = match[1]
    return {
      src: attrs.match(/src="([^"]+)"/)?.[1],
      alt: attrs.match(/alt="([^"]+)"/)?.[1],
    }
  })
}

const supportedClientFacts = [
  "Enterprise organizations on an allowlist",
  "disabled by default",
  "Kilo Code for VS Code 7.11.3+",
  "Kilo CLI/TUI 7.11.3+",
  "Kilo for JetBrains 7.2.1-rc.27+",
  "bundled Core 7.11.3",
  "Cloud Agents are not supported yet.",
]

describe("managed permission documentation", () => {
  it("keeps Enterprise Groups canonical and links member guidance", () => {
    const enterprise = groups()
    const editor = vscode()
    const plugin = jetbrains()
    const local = agent()

    expect(enterprise).toContain(
      "[Organization-managed permissions](/docs/code-with-ai/platforms/vscode#organization-managed-permissions)",
    )
    expect(enterprise).toContain("[Agent Permissions](/docs/customize/agent-permissions)")
    expect(editor).toContain("## Organization-managed permissions")
    expect(editor).toContain(
      "[managed permission policies](/docs/collaborate/enterprise/groups#managed-permission-policies)",
    )
    expect(plugin).toContain(
      "[managed permission policies](/docs/collaborate/enterprise/groups#managed-permission-policies)",
    )
    expect(local).toContain(
      "[Managed permission policies](/docs/collaborate/enterprise/groups#managed-permission-policies)",
    )
    expect(local).toContain(
      "[Organization-managed permissions](/docs/code-with-ai/platforms/vscode#organization-managed-permissions)",
    )

    expect(anchors(enterprise)).toContain("managed-permission-policies")
    expect(anchors(enterprise)).toContain("behavior-matrix")
    expect(anchors(enterprise)).not.toContain("pilot-test-matrix")
    expect(anchors(editor)).toContain("organization-managed-permissions")
    expect(anchors(editor)).not.toContain("managed-permission-policies")
  })

  it("resolves cross-page anchors used by the managed-permission docs", () => {
    const pages = new Map([
      ["/docs/collaborate/enterprise/groups", groups()],
      ["/docs/code-with-ai/platforms/vscode", vscode()],
      ["/docs/code-with-ai/platforms/jetbrains", jetbrains()],
      ["/docs/customize/agent-permissions", agent()],
    ])
    for (const [route, page] of pages) {
      for (const match of page.matchAll(/\]\((\/docs\/[^)\s]+)\)/g)) {
        const [target, hash] = match[1].split("#")
        const content = pages.get(target)
        if (!content) continue
        if (hash) expect(anchors(content), `${route} -> ${match[1]}`).toContain(hash)
      }
    }
  })

  it("documents allowlist-gated availability, supported clients, and the Cloud Agents limitation on every page", () => {
    for (const page of [groups(), vscode(), jetbrains(), agent()]) {
      for (const fact of supportedClientFacts) {
        expect(page).toContain(fact)
      }
      expect(page).not.toMatch(/\bpilot\b/i)
      expect(page).not.toMatch(/all Enterprise organizations/i)
      expect(page).not.toMatch(/managed permission policies enabled/i)
      expect(page).not.toMatch(/Cloud Agents are covered by/i)
      expect(page).not.toMatch(/Cloud Agents are protected by/i)
    }

    const enterprise = groups()
    expect(enterprise).toContain("unsupported policy schema version fails closed")
    expect(enterprise).toContain("Clients enforce policies client-side.")
  })

  it("explains restrict-only allow, strictest-wins composition, and OS additions", () => {
    const enterprise = groups()

    expect(enterprise).toContain("**restrict-only ceilings**")
    expect(enterprise).toContain("It does **not** force execution or turn on auto-approval")
    expect(enterprise).toContain("**strictest wins**")
    expect(enterprise).toContain("**All OS** baseline")
    expect(enterprise).toContain("**Approval provenance:**")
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
      expect(page).not.toMatch(/provides customer-grade shell isolation/i)
      expect(page).not.toMatch(/hosted enforcement/i)
    }

    expect(enterprise).toContain("An organization **allow** does not bypass stricter local approval or denial")
    expect(local).toContain("Organization `allow` does not bypass a stricter local `ask` or `deny`")
    expect(enterprise).toContain("Managed MCP policy controls tool-call permission only")
    expect(enterprise).toContain("does not provide network-egress control")
    expect(enterprise).toContain("The examples are illustrative, not an organization's real configuration.")
    expect(enterprise).not.toMatch(/\b(?:CUS|BIN|RL|CFG)-\d+/)

    const matrix = enterprise.slice(enterprise.indexOf("### Behavior matrix"))
    expect(matrix).toContain("| Area | Scenario | Expected decision |")
    expect(matrix).toContain("| Tool |")
    expect(matrix).toContain("| File |")
    expect(matrix).toContain("| Shell |")
    expect(matrix).toContain("| MCP |")
    expect(matrix).toContain("| Shell startup |")
    expect(matrix).toContain("Outside the cooperative boundary")
  })

  it("documents real screenshots with descriptive alt text and synthetic-data guardrails", () => {
    const enterprise = groups()
    const editor = vscode()

    const cloudImages = images(enterprise)
    expect(cloudImages.map((image) => image.src)).toContain("/docs/img/enterprise/policy-authoring.webp")
    expect(cloudImages.map((image) => image.src)).toContain("/docs/img/enterprise/member-policy-diagnostics.webp")
    const authoringAlt =
      cloudImages.find((image) => image.src === "/docs/img/enterprise/policy-authoring.webp")?.alt ?? ""
    const diagnosticsAlt =
      cloudImages.find((image) => image.src === "/docs/img/enterprise/member-policy-diagnostics.webp")?.alt ?? ""
    expect(authoringAlt).toContain("synthetic")
    expect(authoringAlt).toContain("Supported clients")
    expect(authoringAlt).toContain("Cloud Agents are not supported yet")
    expect(diagnosticsAlt).toContain("placeholder")
    expect(diagnosticsAlt).toContain("Supported clients")
    expect(diagnosticsAlt).toContain("Example member")
    expect(diagnosticsAlt).toContain("Example model")

    const editorImages = images(editor)
    expect(editorImages.map((image) => image.src)).toContain(
      "/docs/img/screenshot-tests/kilo-vscode/visual-regression/composite-webview/managed-approval-chromium-linux.png",
    )
    expect(editorImages.map((image) => image.src)).toContain(
      "/docs/img/screenshot-tests/kilo-vscode/visual-regression/prompt-input/managed-auto-approve-chromium-linux.png",
    )
    const approvalAlt =
      editorImages.find(
        (image) =>
          image.src ===
          "/docs/img/screenshot-tests/kilo-vscode/visual-regression/composite-webview/managed-approval-chromium-linux.png",
      )?.alt ?? ""
    const lockedAlt =
      editorImages.find(
        (image) =>
          image.src ===
          "/docs/img/screenshot-tests/kilo-vscode/visual-regression/prompt-input/managed-auto-approve-chromium-linux.png",
      )?.alt ?? ""
    expect(approvalAlt).toContain("one-time approval")
    expect(approvalAlt).toContain("Allow once")
    expect(lockedAlt).toContain("Your organization requires manual approvals. Your saved setting is unchanged.")

    for (const image of [...cloudImages, ...editorImages]) {
      expect(image.alt?.length ?? 0).toBeGreaterThan(20)
      expect(image.alt).not.toMatch(/^(?:image|screenshot|ui)$/i)
    }

    expect(enterprise).not.toMatch(
      /e2e-permission-policy|trial\.engineer@example\.com|trial\.admin@example\.com|trial\/model|Trial model|Trial engineer/i,
    )
    expect(enterprise).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
    expect(enterprise).toContain("catalog.example.com")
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
    expect(editor).toContain("**Approval provenance**")
    expect(editor).toContain("No forced auto-approval")
    expect(editor).toContain("Run `/reload` from the prompt")
    expect(editor).toContain("When the refreshed policy still allows or asks for the action")
    expect(editor).toContain(
      "Organization permission policy changed before execution. Retry the operation for a new authorization.",
    )
    expect(editor).toContain("If the refreshed policy now denies the action or cannot be verified")
    expect(editor).toContain("Organization permission policy is unavailable.")
    expect(editor).toContain("Update Kilo to use this organization's permission policy.")
    expect(editor).toContain("Your organization does not allow unrestricted mode.")
  })
})
