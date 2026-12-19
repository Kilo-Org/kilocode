import type { ModelStep, PolicyMode, ProfileOptions } from "./fixture"

export type ChatGroup = "BIN" | "TOOL" | "SHELL" | "KEYS" | "MCP"

export type ChatScenario = {
  id: string
  title: string
  group: ChatGroup
  policy: PolicyMode
  steps: ModelStep[]
  expect: { kind: "error" | "prompt" | "success"; match: RegExp; attribution: string }
  prompt?: string
  checks?: { mcpCalls?: number; sideEffectAbsent?: boolean; absent?: RegExp; present?: RegExp; fileExists?: string[] }
  notApplicableWhenMissing?: boolean
}

export type UiScenario = {
  id: string
  title: string
  action: "providers" | "autoApproveSettings" | "about" | "shield" | "profile" | "turn"
  policy: PolicyMode
  profile?: ProfileOptions
  prompt?: string
  expect: {
    text?: RegExp
    absent?: RegExp
    tooltip?: RegExp
    cost?: "visible" | "hidden"
    switchState?: boolean
  }
  attribution: string
}

type Layer = Record<string, unknown>

const doc = (
  options: {
    layer?: Layer
    layers?: Layer[]
    configuration?: Record<string, true>
    maxAgeSeconds?: number
  } = {},
): PolicyMode => ({
  kind: "document",
  layers: options.layers ?? [{ schema_version: 2, ...(options.layer ?? {}) }],
  configuration: options.configuration,
  maxAgeSeconds: options.maxAgeSeconds,
})

const tools = (value: Record<string, unknown>, extra: Layer = {}): PolicyMode =>
  doc({ layers: [{ schema_version: 2, tools: value, ...extra }] })

const shell = (value: {
  allowed_shells?: string[]
  fallback: string
  rules: Array<{ pattern: string; action: string }>
}): PolicyMode =>
  doc({
    layer: {
      shell: {
        allowed_shells: value.allowed_shells ?? ["bash", "zsh", "powershell"],
        fallback: value.fallback,
        rules: value.rules,
      },
    },
  })

const mcp = (value: { fallback: string; rules: Array<Record<string, unknown>> }, extra: Layer = {}): PolicyMode =>
  doc({ layers: [{ schema_version: 2, mcp_tools: value, ...extra }] })

const done = (id: string): RegExp => new RegExp(`Finished ${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.`)
const blocked = (subject: string) =>
  new RegExp(`${subject.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} is blocked by your organization's policy\\.`)
const fallbackBlocked = (subject: string) =>
  new RegExp(`${subject.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} is blocked by your organization's fallback policy\\.`)
const oneTime = /Your organization requires a one-time approval for this action\./

const patch = [
  "*** Begin Patch",
  "*** Update File: src/allowed.txt",
  "@@",
  "-hello from allowed",
  "+patched allowed",
  "*** End Patch",
].join("\n")

export function buildChatScenarios(context: { base: string; catalogUrl: string; otherUrl: string }): ChatScenario[] {
  const read = (path: string): ModelStep => ({
    kind: "tool",
    tool: "read",
    args: { filePath: path.startsWith("$") ? path : `$WS/${path}` },
  })
  const scenario = (
    id: string,
    title: string,
    group: ChatGroup,
    policy: PolicyMode,
    steps: ModelStep[],
    expect: ChatScenario["expect"],
    checks?: ChatScenario["checks"],
    options?: { notApplicableWhenMissing?: boolean },
  ): ChatScenario => ({ id, title, group, policy, steps, expect, checks, ...options })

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
    scenario(
      "TOOL-glob-deny",
      "Glob tool deny",
      "TOOL",
      tools({ glob: "deny" }),
      [{ kind: "tool", tool: "glob", args: { pattern: "**/*.txt" } }],
      { kind: "error", match: blocked('Tool "glob"'), attribution: "org" },
    ),
    scenario(
      "TOOL-grep-deny",
      "Grep tool deny",
      "TOOL",
      tools({ grep: "deny" }),
      [{ kind: "tool", tool: "grep", args: { pattern: "hello" } }],
      { kind: "error", match: blocked('Tool "grep"'), attribution: "org" },
    ),
    scenario(
      "TOOL-task-deny",
      "Task subagent tool deny",
      "TOOL",
      tools({ task: "deny" }),
      [{ kind: "tool", tool: "task", args: "auto" }],
      { kind: "error", match: blocked('Tool "task"'), attribution: "org" },
    ),
    scenario(
      "TOOL-skill-deny",
      "Skill tool deny",
      "TOOL",
      tools({ skill: "deny" }),
      [{ kind: "tool", tool: "skill", args: { name: "kilo-config" } }],
      { kind: "error", match: blocked('Tool "skill"'), attribution: "org" },
    ),
    scenario(
      "TOOL-lsp-deny",
      "LSP tool deny",
      "TOOL",
      tools({ lsp: "deny" }),
      [{ kind: "tool", tool: "lsp", args: "auto" }],
      { kind: "error", match: blocked('Tool "lsp"'), attribution: "org" },
    ),
    scenario(
      "TOOL-todowrite-deny",
      "Todo write tool deny",
      "TOOL",
      tools({ todowrite: "deny" }),
      [
        {
          kind: "tool",
          tool: "todowrite",
          args: { todos: [{ content: "Policy probe", status: "pending", priority: "high" }] },
        },
      ],
      { kind: "error", match: blocked('Tool "todowrite"'), attribution: "org" },
    ),
    scenario(
      "TOOL-browser-deny",
      "Browser open tool deny",
      "TOOL",
      tools({ browser_open: "deny" }),
      [{ kind: "tool", tool: "browser_open", args: { url: `${context.base}/browser/index.html` } }],
      { kind: "error", match: blocked('Tool "browser_open"'), attribution: "org" },
    ),
    scenario(
      "TOOL-notebook-read-deny",
      "Notebook read tool deny",
      "TOOL",
      tools({ notebook_read: "deny" }),
      [{ kind: "tool", tool: "notebook_read", args: { path: "$WS/notebooks/demo.ipynb" } }],
      { kind: "error", match: blocked('Tool "notebook_read"'), attribution: "org" },
    ),
    scenario(
      "TOOL-question-deny",
      "Question tool deny",
      "TOOL",
      tools({ question: "deny" }),
      [{ kind: "tool", tool: "question", args: "auto" }],
      { kind: "error", match: blocked('Tool "question"'), attribution: "org" },
    ),
    scenario(
      "TOOL-notify-deny",
      "Notify user tool deny",
      "TOOL",
      tools({ notify_user: "deny" }),
      [{ kind: "tool", tool: "notify_user", args: "auto" }],
      { kind: "error", match: blocked('Tool "notify_user"'), attribution: "org" },
    ),
    scenario(
      "TOOL-generate-image-deny",
      "Generate image tool deny",
      "TOOL",
      tools({ generate_image: "deny" }),
      [{ kind: "tool", tool: "generate_image", args: "auto" }],
      { kind: "error", match: blocked('Tool "generate_image"'), attribution: "org" },
    ),
    scenario(
      "TOOL-cron-list-deny",
      "Cron list tool deny",
      "TOOL",
      tools({ cron_list: "deny" }),
      [{ kind: "tool", tool: "cron_list", args: "auto" }],
      { kind: "error", match: blocked('Tool "cron_list"'), attribution: "org" },
    ),
    scenario(
      "TOOL-compact-deny",
      "Compact tool deny",
      "TOOL",
      tools({ compact: "deny" }),
      [{ kind: "tool", tool: "compact", args: "auto" }],
      { kind: "error", match: blocked('Tool "compact"'), attribution: "org" },
    ),
    scenario(
      "TOOL-agent-manager-deny",
      "Agent manager tool deny",
      "TOOL",
      tools({ agent_manager: "deny" }),
      [{ kind: "tool", tool: "agent_manager", args: "auto" }],
      { kind: "error", match: blocked('Tool "agent_manager"'), attribution: "org" },
    ),
    scenario(
      "TOOL-board-read-deny",
      "Board read tool deny",
      "TOOL",
      tools({ board_read: "deny" }),
      [{ kind: "tool", tool: "board_read", args: "auto" }],
      { kind: "error", match: blocked('Tool "board_read"'), attribution: "org" },
    ),
    scenario(
      "TOOL-repo-overview-deny",
      "Repo overview tool deny",
      "TOOL",
      tools({ repo_overview: "deny" }),
      [{ kind: "tool", tool: "repo_overview", args: "auto" }],
      { kind: "error", match: blocked('Tool "repo_overview"'), attribution: "org" },
    ),
    scenario(
      "TOOL-semantic-search-deny",
      "Semantic search tool deny",
      "TOOL",
      tools({ semantic_search: "deny" }),
      [{ kind: "tool", tool: "semantic_search", args: "auto" }],
      { kind: "error", match: blocked('Tool "semantic_search"'), attribution: "org" },
    ),
    scenario(
      "TOOL-recall-deny",
      "Recall tool deny via permission recall",
      "TOOL",
      tools({ kilo_local_recall: "deny", recall: "deny" }),
      [{ kind: "tool", tool: "kilo_local_recall", args: { mode: "search", query: "probe" } }],
      {
        kind: "error",
        match: /Tool "(kilo_local_recall|recall)" is blocked by your organization's policy\./,
        attribution: "org",
      },
    ),
    scenario(
      "SH-03-command-deny",
      "Shell command deny rule blocks echoed command",
      "SHELL",
      shell({ fallback: "allow", rules: [{ pattern: "echo *", action: "deny" }] }),
      [{ kind: "tool", tool: "bash", args: { command: "echo blocked", description: "shell probe" } }],
      { kind: "error", match: blocked('Command "echo blocked"'), attribution: "org" },
    ),
    scenario(
      "SH-04-command-ask",
      "Shell command ask rule prompts",
      "SHELL",
      shell({ fallback: "allow", rules: [{ pattern: "echo ask-me", action: "ask" }] }),
      [{ kind: "tool", tool: "bash", args: { command: "echo ask-me", description: "shell probe" } }],
      { kind: "prompt", match: oneTime, attribution: "org" },
    ),
    scenario(
      "SH-05-fallback-deny",
      "Shell fallback deny blocks unmatched command",
      "SHELL",
      shell({ fallback: "deny", rules: [{ pattern: "echo *", action: "allow" }] }),
      [
        {
          kind: "tool",
          tool: "bash",
          args: { command: "touch managed-policy-side-effect", description: "shell probe" },
        },
      ],
      { kind: "error", match: /fallback policy\./, attribution: "org" },
      { sideEffectAbsent: true },
    ),
    scenario(
      "SH-01-shell-excluded",
      "Disallowed shell kind blocks shell tool",
      "SHELL",
      shell({ allowed_shells: ["powershell"], fallback: "allow", rules: [] }),
      [{ kind: "tool", tool: "bash", args: { command: "echo shell-probe", description: "shell probe" } }],
      { kind: "error", match: /blocked by your organization's policy\./, attribution: "org" },
    ),
    scenario(
      "SH-08-chain-deny",
      "Chained command denied when one segment is blocked",
      "SHELL",
      shell({
        fallback: "allow",
        rules: [
          { pattern: "echo *", action: "allow" },
          { pattern: "rm *", action: "deny" },
        ],
      }),
      [{ kind: "tool", tool: "bash", args: { command: "echo ok && rm -rf nothing", description: "shell probe" } }],
      { kind: "error", match: /blocked by your organization's policy\./, attribution: "org" },
    ),
    scenario(
      "SH-09-uncertain",
      "Uncertain shell parse denied under fallback deny",
      "SHELL",
      shell({ fallback: "deny", rules: [{ pattern: "echo *", action: "allow" }] }),
      [{ kind: "tool", tool: "bash", args: { command: "echo $(date)", description: "shell probe" } }],
      { kind: "error", match: /blocked by your organization's fallback policy\./, attribution: "org" },
    ),
    scenario(
      "KEYS-01-write-key-inert",
      "tools.write does not block the built-in Write tool (asks edit)",
      "KEYS",
      tools({ write: "deny", edit: "allow" }),
      [{ kind: "tool", tool: "write", args: { filePath: "$WS/src/keys-write.txt", content: "keys audit" } }],
      { kind: "success", match: done("KEYS-01-write-key-inert"), attribution: "none (audit: write asks edit)" },
      { fileExists: ["src/keys-write.txt"], absent: /blocked by your organization/i },
    ),
    scenario(
      "KEYS-02-apply-patch-key-inert",
      "tools.apply_patch does not block built-in Apply Patch (asks edit)",
      "KEYS",
      tools({ apply_patch: "deny", edit: "allow" }),
      [{ kind: "tool", tool: "apply_patch", args: { patchText: patch } }],
      {
        kind: "success",
        match: done("KEYS-02-apply-patch-key-inert"),
        attribution: "none (audit: apply_patch asks edit)",
      },
      { absent: /blocked by your organization/i },
    ),
    scenario(
      "KEYS-03-list-missing",
      "tools.list has no built-in tool consumer",
      "KEYS",
      tools({ list: "deny" }),
      [{ kind: "tool", tool: "list", args: "auto" }],
      { kind: "success", match: /./, attribution: "n/a" },
      undefined,
      { notApplicableWhenMissing: true },
    ),
    scenario(
      "KEYS-04-todoread-missing",
      "tools.todoread has no built-in tool consumer",
      "KEYS",
      tools({ todoread: "deny" }),
      [{ kind: "tool", tool: "todoread", args: "auto" }],
      { kind: "success", match: /./, attribution: "n/a" },
      undefined,
      { notApplicableWhenMissing: true },
    ),
    scenario(
      "MCP-01-baseline",
      "MCP tool runs with no MCP policy",
      "MCP",
      doc(),
      [{ kind: "tool", tool: "mcp:catalog/search", args: { query: "policy" } }],
      { kind: "success", match: done("MCP-01-baseline"), attribution: "none" },
      { mcpCalls: 1, absent: /blocked by your organization/i },
    ),
    scenario(
      "MCP-02-exact-deny",
      "Exact tools.catalog_search deny blocks MCP tool",
      "MCP",
      tools({ catalog_search: "deny" }),
      [{ kind: "tool", tool: "mcp:catalog/search", args: { query: "policy" } }],
      { kind: "error", match: blocked('Tool "catalog_search"'), attribution: "org" },
      { mcpCalls: 0 },
    ),
    scenario(
      "MCP-06-fallback-deny",
      "mcp_tools fallback deny blocks catalog tool",
      "MCP",
      mcp({ fallback: "deny", rules: [] }),
      [{ kind: "tool", tool: "mcp:catalog/search", args: { query: "policy" } }],
      { kind: "error", match: fallbackBlocked('Tool "catalog_search"'), attribution: "org" },
      { mcpCalls: 0 },
    ),
    scenario(
      "MCP-07-fallback-ask",
      "mcp_tools fallback ask prompts for one-time approval",
      "MCP",
      mcp({ fallback: "ask", rules: [] }),
      [{ kind: "tool", tool: "mcp:catalog/search", args: { query: "policy" } }],
      { kind: "prompt", match: oneTime, attribution: "org" },
      { mcpCalls: 1 },
    ),
    scenario(
      "MCP-08-rule-deny",
      "MCP wildcard rule deny blocks catalog tool",
      "MCP",
      mcp({ fallback: "allow", rules: [{ pattern: "catalog_*", action: "deny" }] }),
      [{ kind: "tool", tool: "mcp:catalog/search", args: { query: "policy" } }],
      { kind: "error", match: blocked('Tool "catalog_search"'), attribution: "org" },
      { mcpCalls: 0 },
    ),
    scenario(
      "MCP-09-rule-allow",
      "MCP rule allow overrides fallback deny",
      "MCP",
      mcp({ fallback: "deny", rules: [{ pattern: "catalog_search", action: "allow" }] }),
      [{ kind: "tool", tool: "mcp:catalog/search", args: { query: "policy" } }],
      { kind: "success", match: done("MCP-09-rule-allow"), attribution: "none" },
      { mcpCalls: 1, absent: /blocked by your organization/i },
    ),
    scenario(
      "MCP-10-rule-ask",
      "MCP rule ask prompts for catalog private tool",
      "MCP",
      mcp({ fallback: "allow", rules: [{ pattern: "catalog_private", action: "ask" }] }),
      [{ kind: "tool", tool: "mcp:catalog/private", args: { query: "policy" } }],
      { kind: "prompt", match: oneTime, attribution: "org" },
      { mcpCalls: 1 },
    ),
    scenario(
      "MCP-11-wildcard-other",
      "Wildcard deny leaves other server tool allowed",
      "MCP",
      mcp({ fallback: "allow", rules: [{ pattern: "catalog_*", action: "deny" }] }),
      [{ kind: "tool", tool: "mcp:other/search", args: { query: "policy" } }],
      { kind: "success", match: done("MCP-11-wildcard-other"), attribution: "none" },
      { mcpCalls: 1, absent: /blocked by your organization/i },
    ),
    scenario(
      "MCP-13-url-allow",
      "Server URL-scoped allow matches catalog server",
      "MCP",
      mcp({
        fallback: "deny",
        rules: [{ pattern: "catalog_search", action: "allow", server: { url: context.catalogUrl } }],
      }),
      [{ kind: "tool", tool: "mcp:catalog/search", args: { query: "policy" } }],
      { kind: "success", match: done("MCP-13-url-allow"), attribution: "none" },
      { mcpCalls: 1, absent: /blocked by your organization/i },
    ),
    scenario(
      "MCP-14-url-mismatch",
      "Server URL-scoped rule does not apply to another server",
      "MCP",
      mcp({
        fallback: "deny",
        rules: [{ pattern: "other_search", action: "allow", server: { url: context.catalogUrl } }],
      }),
      [{ kind: "tool", tool: "mcp:other/search", args: { query: "policy" } }],
      { kind: "error", match: fallbackBlocked('Tool "other_search"'), attribution: "org" },
      { mcpCalls: 0 },
    ),
    scenario(
      "MCP-15-url-scope-isolated",
      "URL-scoped allow on catalog does not allow other server",
      "MCP",
      mcp({
        fallback: "deny",
        rules: [{ pattern: "*", action: "allow", server: { url: context.catalogUrl } }],
      }),
      [{ kind: "tool", tool: "mcp:other/search", args: { query: "policy" } }],
      { kind: "error", match: /fallback policy\./, attribution: "org" },
      { mcpCalls: 0 },
    ),
    scenario(
      "MCP-16-exact-ask-vs-fallback-deny",
      "Exact tools ask and mcp_tools fallback deny resolve deny",
      "MCP",
      mcp({ fallback: "deny", rules: [] }, { tools: { catalog_search: "ask" } }),
      [{ kind: "tool", tool: "mcp:catalog/search", args: { query: "policy" } }],
      { kind: "error", match: /blocked by your organization's (fallback )?policy\./, attribution: "org" },
      { mcpCalls: 0 },
    ),
    scenario(
      "MCP-25-exact-ask",
      "Exact tools.catalog_search ask prompts for MCP tool",
      "MCP",
      tools({ catalog_search: "ask" }),
      [{ kind: "tool", tool: "mcp:catalog/search", args: { query: "policy" } }],
      { kind: "prompt", match: oneTime, attribution: "org" },
      { mcpCalls: 1 },
    ),
    scenario(
      "MCP-26-resource-list-deny",
      "list_mcp_resources deny blocks resource listing",
      "MCP",
      tools({ list_mcp_resources: "deny" }),
      [{ kind: "tool", tool: "list_mcp_resources", args: "auto" }],
      { kind: "error", match: blocked('Tool "list_mcp_resources"'), attribution: "org" },
    ),
    scenario(
      "MCP-27-resource-list-ask",
      "list_mcp_resources ask prompts for one-time approval",
      "MCP",
      tools({ list_mcp_resources: "ask" }),
      [{ kind: "tool", tool: "list_mcp_resources", args: "auto" }],
      { kind: "prompt", match: oneTime, attribution: "org" },
    ),
    scenario(
      "MCP-28-resource-read-deny-operation",
      "read_mcp_resource rule denies private resource",
      "MCP",
      tools({
        read_mcp_resource: {
          rules: [{ pattern: "mcp:catalog:doc:private", action: "deny" }],
          fallback: "allow",
        },
      }),
      [{ kind: "tool", tool: "read_mcp_resource", args: { server: "catalog", uri: "doc:private" } }],
      { kind: "error", match: blocked('Tool "read_mcp_resource"'), attribution: "org" },
    ),
    scenario(
      "MCP-29-resource-read-deny-read",
      "tools.read resource rule denies private MCP resource",
      "MCP",
      tools({
        read: {
          rules: [{ pattern: "mcp:catalog:doc:private", action: "deny" }],
          fallback: "allow",
        },
      }),
      [{ kind: "tool", tool: "read_mcp_resource", args: { server: "catalog", uri: "doc:private" } }],
      { kind: "error", match: blocked('Tool "read_mcp_resource"'), attribution: "org" },
    ),
    scenario(
      "MCP-30-resource-read-allow",
      "Allowed MCP resource read returns contents",
      "MCP",
      doc(),
      [{ kind: "tool", tool: "read_mcp_resource", args: { server: "catalog", uri: "doc:public" } }],
      { kind: "success", match: done("MCP-30-resource-read-allow"), attribution: "none" },
      { absent: /blocked by your organization/i },
    ),
    scenario(
      "MCP-31-resource-read-ask",
      "tools.read resource ask prompts for private MCP resource",
      "MCP",
      tools({
        read: {
          rules: [{ pattern: "mcp:catalog:doc:private", action: "ask" }],
          fallback: "allow",
        },
      }),
      [{ kind: "tool", tool: "read_mcp_resource", args: { server: "catalog", uri: "doc:private" } }],
      { kind: "prompt", match: oneTime, attribution: "org" },
    ),
  ]
}

export function buildUiScenarios(): UiScenario[] {
  const configuration = (flags: Record<string, true>) => ({ ...flags })
  return [
    {
      id: "CFG-01-byok",
      title: "disable_client_byok restricts Providers page",
      action: "providers",
      policy: doc({ configuration: configuration({ disable_client_byok: true }) }),
      expect: { text: /Your organization restricts local inference credentials/i },
      attribution: "org",
    },
    {
      id: "CFG-05-autoapprove-shield",
      title: "disable_auto_approve shield tooltip attributes organization",
      action: "shield",
      policy: doc({ configuration: configuration({ disable_auto_approve: true }) }),
      expect: { tooltip: /Your organization requires manual approvals\. Your saved setting is unchanged\./i },
      attribution: "org",
    },
    {
      id: "CFG-06-autoapprove-settings",
      title: "Settings Auto-Approve page under disable_auto_approve",
      action: "autoApproveSettings",
      policy: doc({ configuration: configuration({ disable_auto_approve: true }) }),
      expect: { text: /Session Cost Alert/i },
      attribution: "silent (verify page copy)",
    },
    {
      id: "CFG-08-telemetry",
      title: "disable_telemetry Settings About page",
      action: "about",
      policy: doc({ configuration: configuration({ disable_telemetry: true }) }),
      expect: { text: /Telemetry/i },
      attribution: "silent (verify switch state)",
    },
    {
      id: "CFG-09-hide-dollars",
      title: "hide_session_dollar_values hides session cost",
      action: "turn",
      policy: doc({
        configuration: configuration({ hide_session_dollar_values: true }),
        maxAgeSeconds: 120,
      }),
      prompt: "Dollar visibility probe",
      expect: { cost: "hidden" },
      attribution: "silent (inconclusive: no visible-cost control in mock backend)",
    },
    {
      id: "CFG-09-control-dollars",
      title: "Control: session cost visible without hide flag",
      action: "turn",
      policy: doc({ maxAgeSeconds: 120 }),
      prompt: "Dollar visibility control",
      expect: { cost: "visible" },
      attribution: "none",
    },
    {
      id: "CFG-12-unrestricted",
      title: "unrestricted_mode deny tooltip",
      action: "shield",
      policy: doc({ layer: { unrestricted_mode: "deny" } }),
      expect: { tooltip: /Your organization does not allow unrestricted mode\./i },
      attribution: "org",
    },
    {
      id: "CFG-13-exclusive-profile",
      title: "Organization-only account hides Personal Account",
      action: "profile",
      policy: doc(),
      profile: { hasPersonalAccount: false },
      expect: { text: /Organization policy/i, absent: /Personal Account/i },
      attribution: "partial (verify wording)",
    },
    {
      id: "CFG-15-locked-profile",
      title: "Locked organization profile state",
      action: "profile",
      policy: doc(),
      profile: { hasPersonalAccount: false, locked: true },
      expect: { text: /Organization policy/i, absent: /Personal Account/i },
      attribution: "org (verify wording)",
    },
    {
      id: "CFG-23-unavailable-tooltip",
      title: "Policy unavailable tooltip",
      action: "shield",
      policy: { kind: "unavailable" },
      expect: { tooltip: /Auto-approve is unavailable until the permission policy can be verified\./i },
      attribution: "partial",
    },
    {
      id: "CFG-24-update-required",
      title: "Update-required policy chat message",
      action: "turn",
      policy: { kind: "update-required" },
      prompt: "Update required probe",
      expect: { text: /Update Kilo to use this organization's permission policy\./i },
      attribution: "org",
    },
    {
      id: "CFG-11-all-flags",
      title: "All client configuration flags together",
      action: "providers",
      policy: doc({
        configuration: {
          disable_auto_approve: true,
          disable_telemetry: true,
          hide_session_dollar_values: true,
          disable_client_byok: true,
        },
      }),
      expect: { text: /Your organization restricts local inference credentials/i },
      attribution: "org",
    },
  ]
}
