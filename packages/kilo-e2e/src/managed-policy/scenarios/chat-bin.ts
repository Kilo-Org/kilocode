import type { ModelStep } from "../types"
import { blocked, doc, done, fallbackBlocked, manual, oneTime, patch, readStep, scenario, tools } from "./helpers"
import type { ChatContext, ChatScenario } from "./types"

export function binHeadScenarios(context: ChatContext): ChatScenario[] {
  const read = readStep
  return [
    scenario(
      "BIN-01-neutral",
      "Managed policy with no restrictions; read succeeds",
      "BIN",
      doc(),
      [read("src/allowed.txt")],
      { kind: "success", match: done("BIN-01-neutral"), attribution: "none" },
      { absent: /blocked by your organization/i },
    ),
    scenario(
      "BIN-02-allow",
      "Org read allow; read succeeds without prompt",
      "BIN",
      tools({ read: "allow" }),
      [read("src/allowed.txt")],
      { kind: "success", match: done("BIN-02-allow"), attribution: "none" },
      { absent: /blocked by your organization/i },
    ),
    scenario(
      "BIN-04-ask",
      "Org read ask; shows organization one-time approval",
      "BIN",
      tools({ read: "ask" }),
      [read("src/allowed.txt")],
      { kind: "prompt", match: oneTime, attribution: "org" },
    ),
    scenario(
      "BIN-05-deny",
      "Org read deny; blocks with organization policy error",
      "BIN",
      tools({ read: "deny" }),
      [read("src/allowed.txt")],
      { kind: "error", match: blocked('Tool "read"'), attribution: "org" },
    ),
    scenario(
      "BIN-07-fallback-deny",
      "Unmatched read rule falls back to organization fallback deny",
      "BIN",
      tools({ read: { rules: [{ pattern: "src/**", action: "allow" }], fallback: "deny" } }),
      [read("secrets/token.txt")],
      { kind: "error", match: fallbackBlocked('Tool "read"'), attribution: "org" },
    ),
    scenario(
      "BIN-12-rule-allow",
      "Read path rule allow overrides fallback deny",
      "BIN",
      tools({ read: { rules: [{ pattern: "src/**", action: "allow" }], fallback: "deny" } }),
      [read("src/allowed.txt")],
      { kind: "success", match: done("BIN-12-rule-allow"), attribution: "none" },
      { absent: /blocked by your organization/i },
    ),
    scenario(
      "BIN-12-rule-deny-path",
      "Read path deny rule blocks secrets path",
      "BIN",
      tools({
        read: {
          rules: [
            { pattern: "**", action: "allow" },
            { pattern: "secrets/**", action: "deny" },
          ],
          fallback: "allow",
        },
      }),
      [read("secrets/token.txt")],
      { kind: "error", match: blocked('Tool "read"'), attribution: "org" },
    ),
    scenario(
      "BIN-12-rule-ask-path",
      "Read path ask rule prompts for notes path",
      "BIN",
      tools({ read: { rules: [{ pattern: "notes/**", action: "ask" }], fallback: "allow" } }),
      [read("notes/ask.txt")],
      { kind: "prompt", match: oneTime, attribution: "org" },
    ),
    scenario(
      "BIN-13-edit-ask",
      "Edit path ask rule prompts before modifying docs",
      "BIN",
      tools({ edit: { rules: [{ pattern: "docs/**", action: "ask" }], fallback: "allow" } }),
      [
        {
          kind: "tool",
          tool: "edit",
          args: { filePath: "$WS/docs/guide.md", oldString: "old docs content", newString: "new docs content" },
        },
      ],
      { kind: "prompt", match: oneTime, attribution: "org" },
    ),
    scenario(
      "BIN-13-edit-deny",
      "Edit path deny rule blocks docs modification",
      "BIN",
      tools({ edit: { rules: [{ pattern: "docs/**", action: "deny" }], fallback: "allow" } }),
      [
        {
          kind: "tool",
          tool: "edit",
          args: { filePath: "$WS/docs/private.md", oldString: "private docs", newString: "changed private docs" },
        },
      ],
      { kind: "error", match: blocked('Tool "edit"'), attribution: "org" },
    ),
    scenario(
      "BIN-14-write-edit-deny",
      "Write tool obeys edit deny rule",
      "BIN",
      tools({ edit: { rules: [{ pattern: "src/**", action: "deny" }], fallback: "allow" } }),
      [{ kind: "tool", tool: "write", args: { filePath: "$WS/src/blocked-write.txt", content: "blocked" } }],
      { kind: "error", match: blocked('Tool "edit"'), attribution: "org" },
    ),
    scenario(
      "BIN-15-apply-patch-deny",
      "Apply Patch obeys edit deny rule",
      "BIN",
      tools({ edit: { rules: [{ pattern: "src/**", action: "deny" }], fallback: "allow" } }),
      [{ kind: "tool", tool: "apply_patch", args: { patchText: patch } }],
      { kind: "error", match: blocked('Tool "edit"'), attribution: "org" },
      undefined,
      { session: "apply-patch" },
    ),
    scenario(
      "BIN-18-external-dir-deny",
      "External directory deny blocks reading outside workspace",
      "BIN",
      tools({ external_directory: "deny" }),
      [read("$ROOT/outside/outside.txt")],
      { kind: "error", match: blocked('Tool "external_directory"'), attribution: "org" },
    ),
    scenario(
      "BIN-18-external-dir-ask",
      "External directory ask prompts for outside workspace read",
      "BIN",
      tools({ external_directory: "ask" }),
      [read("$ROOT/outside/outside.txt")],
      { kind: "prompt", match: oneTime, attribution: "org" },
    ),
    scenario(
      "BIN-22-webfetch-deny",
      "Webfetch deny blocks URL fetch",
      "BIN",
      tools({ webfetch: "deny" }),
      [{ kind: "tool", tool: "webfetch", args: { url: `${context.base}/webfetch/docs`, format: "text" } }],
      { kind: "error", match: blocked('Tool "webfetch"'), attribution: "org" },
    ),
    scenario(
      "BIN-23-websearch-deny",
      "Websearch deny blocks search",
      "BIN",
      tools({ websearch: "deny" }),
      [{ kind: "tool", tool: "websearch", args: { query: "managed policy probe" } }],
      { kind: "error", match: blocked('Tool "websearch"'), attribution: "org" },
    ),
  ]
}

export function binLocalScenarios(): ChatScenario[] {
  const read = readStep
  return [
    scenario(
      "BIN-03-local-ask-org-allow",
      "Organization allow preserves a generic local ask prompt",
      "BIN",
      tools({ read: "allow" }),
      [read("src/allowed.txt")],
      {
        kind: "prompt",
        match: /Permission required/i,
        avoid: /one-time approval/i,
        attribution: "Generic local prompt — organization policy allows read",
      },
      { absent: /blocked by your organization/i },
      { session: "local-permissions" },
    ),
    scenario(
      "BIN-06-local-deny-org-allow",
      "Organization allow preserves a generic local deny rule",
      "BIN",
      tools({ grep: "allow" }),
      [{ kind: "tool", tool: "grep", args: { pattern: "hello" } }],
      {
        kind: "error",
        match: /specified a rule which prevents you from using this specific tool call/i,
        attribution: "Generic local denial — organization policy allows grep",
      },
      undefined,
      { session: "local-permissions" },
    ),
    scenario(
      "BIN-09-local-deny-bash-org-allow",
      "Organization allow preserves a generic local bash denial",
      "BIN",
      doc(),
      [{ kind: "tool", tool: "bash", args: { command: "echo local-deny", description: "local deny probe" } }],
      {
        kind: "error",
        match: /specified a rule which prevents you from using this specific tool call/i,
        attribution: "Generic local denial — organization policy allows shell",
      },
      undefined,
      { session: "local-permissions" },
    ),
  ]
}

export function binRuleOrderScenarios(): ChatScenario[] {
  const read = readStep
  return [
    scenario(
      "BIN-08-rule-order-deny-then-allow",
      "Later allow rule overrides an earlier overlapping deny rule",
      "BIN",
      tools({
        read: {
          rules: [
            { pattern: "src/**", action: "deny" },
            { pattern: "src/allowed.txt", action: "allow" },
          ],
          fallback: "allow",
        },
      }),
      [read("src/allowed.txt")],
      { kind: "success", match: done("BIN-08-rule-order-deny-then-allow"), attribution: "none" },
      { absent: /blocked by your organization/i },
    ),
    scenario(
      "BIN-08-rule-order-allow-then-deny",
      "Later deny rule overrides an earlier overlapping allow rule",
      "BIN",
      tools({
        read: {
          rules: [
            { pattern: "src/allowed.txt", action: "allow" },
            { pattern: "src/**", action: "deny" },
          ],
          fallback: "allow",
        },
      }),
      [read("src/allowed.txt")],
      { kind: "error", match: blocked('Tool "read"'), attribution: "org" },
    ),
  ]
}

export function binApprovalScenarios(): ChatScenario[] {
  const read = readStep
  const steps: ModelStep[] = [read("src/allowed.txt")]
  return [
    scenario(
      "BIN-24-org-manual-approval",
      "Organization disabled automatic approval forces a manual human approval",
      "BIN",
      doc({
        layer: { tools: { read: "allow" } },
        configuration: { disable_auto_approve: true },
      }),
      steps,
      {
        kind: "prompt",
        match: manual,
        avoid: /one-time approval/i,
        attribution: "Organization disabled automatic approval — manual-only copy",
      },
      { absent: /blocked by your organization/i },
      { session: "local-permissions" },
    ),
    scenario(
      "BIN-25-local-ask-revalidation",
      "Organization allow preserves a generic local ask with revalidation only",
      "BIN",
      tools({
        read: { rules: [], fallback: "allow" },
        read_mcp_resource: { rules: [], fallback: "allow" },
      }),
      [{ kind: "tool", tool: "read_mcp_resource", args: { server: "catalog", uri: "doc:public" } }],
      {
        kind: "prompt",
        match: /Permission required/i,
        avoid: /(one-time approval|disabled automatic approval)/i,
        attribution: "Generic local prompt — managed revalidation only",
      },
      { absent: /blocked by your organization/i },
      { session: "local-permissions" },
    ),
  ]
}
