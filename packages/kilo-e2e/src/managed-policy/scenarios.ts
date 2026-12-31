import type { FixtureOptions, ModelStep, PolicyMode, ProfileOptions } from "./fixture"
import { selectScenarios } from "./selector"

export type ChatGroup = "BIN" | "TOOL" | "SHELL" | "KEYS" | "MCP" | "CUSTOM" | "CUSTOMER"
export type ChatSession = "default" | "apply-patch" | "local-permissions" | "code-mode" | "custom-tools"

export const reload = [
  { id: "RL-01-reload-policy-ui", title: "/reload refreshes provider settings, auto-approve state, and model picker" },
  { id: "RL-02-reload-dollars", title: "/reload refreshes session dollar visibility from policy" },
  { id: "RL-03-policy-revision-mid-prompt", title: "Pending permission approval is rejected after a policy revision" },
  { id: "RL-04-reload-unrestricted", title: "/reload refreshes the unrestricted-mode tooltip" },
] as const

export type ChatScenario = {
  id: string
  title: string
  group: ChatGroup
  session?: ChatSession
  policy: PolicyMode
  steps: ModelStep[]
  expect: { kind: "error" | "prompt" | "success"; match: RegExp; attribution: string; avoid?: RegExp }
  prompt?: string
  checks?: {
    mcpCalls?: number
    sideEffectAbsent?: boolean
    absent?: RegExp
    present?: RegExp
    toolResultPresent?: RegExp
    fileExists?: string[]
  }
  notApplicableWhenMissing?: boolean
}

export type UiScenario = {
  id: string
  title: string
  action: "providers" | "autoApproveSettings" | "about" | "shield" | "profile" | "turn" | "org-switch"
  policy: PolicyMode
  profile?: ProfileOptions
  fixture?: FixtureOptions
  loginOnly?: boolean
  orgSwitch?: "approve" | "deny" | "cancel"
  prompt?: string
  resolvePolicy?: PolicyMode
  expect: {
    text?: RegExp
    errorCard?: RegExp
    absent?: RegExp
    textAfter?: RegExp
    absentAfter?: RegExp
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
        allowed_shells: value.allowed_shells ?? ["bash", "dash", "ksh", "sh", "zsh", "powershell"],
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
const manual = /Your organization has disabled automatic approval, so this action needs your approval\./
const customer = doc({
  layers: [
    {
      schema_version: 2,
      shell: {
        allowed_shells: ["bash", "zsh", "powershell"],
        fallback: "ask",
        rules: [
          { pattern: "git log *", action: "allow" },
          { pattern: "git  log ", action: "allow" },
          { pattern: "git branch --list *", action: "allow" },
          { pattern: "git branch --show-current *", action: "allow" },
          { pattern: "git ls-files *", action: "allow" },
          { pattern: "git status *", action: "allow" },
          { pattern: "git show *", action: "allow" },
        ],
      },
    },
    {
      schema_version: 2,
      shell: {
        allowed_shells: ["bash", "zsh", "powershell"],
        fallback: "allow",
        rules: [{ pattern: "Get-Content *", action: "allow" }],
      },
    },
  ],
})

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
    options?: { notApplicableWhenMissing?: boolean; session?: ChatSession },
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
      { session: "apply-patch" },
    ),
    scenario(
      "KEYS-03-list-missing",
      "tools.list has no built-in tool consumer",
      "KEYS",
      tools({ list: "deny" }),
      [{ kind: "tool", tool: "list", args: "auto" }],
      { kind: "success", match: /__expected_missing_builtin_tool__/, attribution: "n/a" },
      undefined,
      { notApplicableWhenMissing: true },
    ),
    scenario(
      "KEYS-04-todoread-missing",
      "tools.todoread has no built-in tool consumer",
      "KEYS",
      tools({ todoread: "deny" }),
      [{ kind: "tool", tool: "todoread", args: "auto" }],
      { kind: "success", match: /__expected_missing_builtin_tool__/, attribution: "n/a" },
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
    scenario(
      "SH-07-shell-rule-order-deny-then-allow",
      "Later shell allow rule overrides an earlier overlapping deny rule",
      "SHELL",
      shell({
        fallback: "allow",
        rules: [
          { pattern: "echo *", action: "deny" },
          { pattern: "echo allowed", action: "allow" },
        ],
      }),
      [{ kind: "tool", tool: "bash", args: { command: "echo allowed", description: "shell order probe" } }],
      { kind: "success", match: done("SH-07-shell-rule-order-deny-then-allow"), attribution: "none" },
      { absent: /blocked by your organization/i },
    ),
    scenario(
      "SH-07-shell-rule-order-allow-then-deny",
      "Later shell deny rule overrides an earlier overlapping allow rule",
      "SHELL",
      shell({
        fallback: "allow",
        rules: [
          { pattern: "echo allowed", action: "allow" },
          { pattern: "echo *", action: "deny" },
        ],
      }),
      [{ kind: "tool", tool: "bash", args: { command: "echo allowed", description: "shell order probe" } }],
      { kind: "error", match: blocked('Command "echo allowed"'), attribution: "org" },
    ),
    scenario(
      "MCP-12-rule-order-deny-then-allow",
      "Later MCP allow rule overrides an earlier overlapping deny rule",
      "MCP",
      mcp({
        fallback: "allow",
        rules: [
          { pattern: "catalog_*", action: "deny" },
          { pattern: "catalog_search", action: "allow" },
        ],
      }),
      [{ kind: "tool", tool: "mcp:catalog/search", args: { query: "policy" } }],
      { kind: "success", match: done("MCP-12-rule-order-deny-then-allow"), attribution: "none" },
      { mcpCalls: 1, absent: /blocked by your organization/i },
    ),
    scenario(
      "MCP-12-rule-order-allow-then-deny",
      "Later MCP deny rule overrides an earlier overlapping allow rule",
      "MCP",
      mcp({
        fallback: "allow",
        rules: [
          { pattern: "catalog_search", action: "allow" },
          { pattern: "catalog_*", action: "deny" },
        ],
      }),
      [{ kind: "tool", tool: "mcp:catalog/search", args: { query: "policy" } }],
      { kind: "error", match: blocked('Tool "catalog_search"'), attribution: "org" },
      { mcpCalls: 0 },
    ),
    scenario(
      "MCP-20-stdio-url-rule-fallback",
      "URL-scoped MCP rule never matches a local stdio server",
      "MCP",
      mcp({
        fallback: "deny",
        rules: [{ pattern: "*", action: "allow", server: { url: context.catalogUrl } }],
      }),
      [{ kind: "tool", tool: "mcp:local/current_directory", args: {} }],
      { kind: "error", match: fallbackBlocked('Tool "local_current_directory"'), attribution: "org" },
      { mcpCalls: 0 },
    ),
    scenario(
      "MCP-32-resource-templates-deny",
      "list_mcp_resource_templates deny blocks template listing",
      "MCP",
      tools({ list_mcp_resource_templates: "deny" }),
      [{ kind: "tool", tool: "list_mcp_resource_templates", args: { server: "catalog" } }],
      { kind: "error", match: blocked('Tool "list_mcp_resource_templates"'), attribution: "org" },
    ),
    scenario(
      "MCP-33-resource-templates-ask",
      "list_mcp_resource_templates ask prompts for the catalog server",
      "MCP",
      tools({ list_mcp_resource_templates: "ask" }),
      [{ kind: "tool", tool: "list_mcp_resource_templates", args: { server: "catalog" } }],
      { kind: "prompt", match: oneTime, attribution: "org" },
    ),
    scenario(
      "MCP-34-resource-templates-allow",
      "Allowed MCP resource template listing completes",
      "MCP",
      doc(),
      [{ kind: "tool", tool: "list_mcp_resource_templates", args: { server: "catalog" } }],
      { kind: "success", match: done("MCP-34-resource-templates-allow"), attribution: "none" },
      { absent: /blocked by your organization/i },
    ),
    scenario(
      "MCP-35-code-mode-nested",
      "Code-mode script enforces MCP allow, deny, and ask policy",
      "MCP",
      mcp({
        fallback: "deny",
        rules: [
          { pattern: "catalog_search", action: "allow", server: { url: context.catalogUrl } },
          { pattern: "catalog_private", action: "deny", server: { url: context.catalogUrl } },
          { pattern: "catalog_review", action: "ask", server: { url: context.catalogUrl } },
        ],
      }),
      [
        {
          kind: "tool",
          tool: "execute",
          args: {
            code: [
              "const results = {}",
              "try { results.search = await tools.catalog.search({}) } catch (error) { results.search = error.message }",
              "try { results.private = await tools.catalog.private({}) } catch (error) { results.private = error.message }",
              "results.review = await tools.catalog.review({})",
              "return results",
            ].join("\n"),
          },
        },
      ],
      { kind: "prompt", match: oneTime, attribution: "org" },
      {
        mcpCalls: 2,
        toolResultPresent: /Tool \\?"catalog_private\\?" is blocked by your organization's policy\./,
      },
      { session: "code-mode" },
    ),
    scenario(
      "CUSTOM-01-plugin-allow",
      "Plugin custom tool is allowed by its source-scoped rule",
      "CUSTOM",
      doc({
        layer: {
          custom_tools: {
            fallback: "deny",
            rules: [
              { pattern: "lint_plugin*", action: "allow", source: "plugin" },
              { pattern: "lint_file*", action: "allow", source: "project" },
            ],
          },
        },
      }),
      [{ kind: "tool", tool: "lint_plugin", args: {} }],
      { kind: "success", match: done("CUSTOM-01-plugin-allow"), attribution: "none" },
      { absent: /blocked by your organization/i, fileExists: ["plugin"] },
      { session: "custom-tools" },
    ),
    scenario(
      "CUSTOM-02-project-allow",
      "Project custom tool is allowed by its source-scoped rule",
      "CUSTOM",
      doc({
        layer: {
          custom_tools: {
            fallback: "deny",
            rules: [
              { pattern: "lint_plugin*", action: "allow", source: "plugin" },
              { pattern: "lint_file*", action: "allow", source: "project" },
            ],
          },
        },
      }),
      [{ kind: "tool", tool: "lint_file", args: {} }],
      { kind: "success", match: done("CUSTOM-02-project-allow"), attribution: "none" },
      { absent: /blocked by your organization/i, fileExists: ["file"] },
      { session: "custom-tools" },
    ),
    scenario(
      "CUSTOM-03-fallback-deny",
      "Project plugin custom tool hits the fallback deny",
      "CUSTOM",
      doc({
        layer: {
          custom_tools: {
            fallback: "deny",
            rules: [
              { pattern: "lint_plugin*", action: "allow", source: "plugin" },
              { pattern: "lint_file*", action: "allow", source: "project" },
            ],
          },
        },
      }),
      [{ kind: "tool", tool: "lint_plugin_local", args: {} }],
      { kind: "error", match: fallbackBlocked('Tool "lint_plugin_local"'), attribution: "org" },
      { absent: undefined },
      { session: "custom-tools" },
    ),

    scenario(
      "BIN-24-org-manual-approval",
      "Organization disabled automatic approval forces a manual human approval",
      "BIN",
      doc({
        layer: { tools: { read: "allow" } },
        configuration: { disable_auto_approve: true },
      }),
      [read("src/allowed.txt")],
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
    scenario(
      "CUS-01-git-allow",
      "Customer All OS Git allow pattern runs without a prompt",
      "CUSTOMER",
      customer,
      [
        {
          kind: "tool",
          tool: "bash",
          args: { command: "git status --short", description: "Check repository status" },
        },
      ],
      { kind: "success", match: done("CUS-01-git-allow"), attribution: "none" },
      { absent: /(blocked by your organization|your organization requires)/i },
    ),
    scenario(
      "CUS-02-get-content-strictest-ask",
      "Windows Get-Content allow cannot weaken the All OS ask fallback",
      "CUSTOMER",
      customer,
      [
        {
          kind: "tool",
          tool: "bash",
          args: { command: "Get-Content src/allowed.txt", description: "Read the customer note" },
        },
      ],
      {
        kind: "prompt",
        match: oneTime,
        avoid: /disabled automatic approval/i,
        attribution: "Organization-policy ask — All OS ask fallback wins over Windows Get-Content allow",
      },
      { absent: /blocked by your organization/i },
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
      title: "Update-required policy shows an in-chat error card",
      action: "turn",
      policy: { kind: "update-required" },
      prompt: "Update required probe",
      expect: {
        text: /Update Kilo to use this organization's permission policy\./i,
        errorCard: /Update Kilo to use this organization's permission policy\./i,
      },
      attribution: "org",
    },
    {
      id: "CFG-25-update-required-recovers",
      title: "Update-required in-chat error clears after policy resolves and /reload",
      action: "turn",
      policy: { kind: "update-required" },
      resolvePolicy: doc({ maxAgeSeconds: 120 }),
      prompt: "Update required recovery probe",
      expect: {
        text: /Update Kilo to use this organization's permission policy\./i,
        errorCard: /Update Kilo to use this organization's permission policy\./i,
        textAfter: /Finished CFG-25-update-required-recovers\./,
      },
      attribution: "org — in-chat error card clears when the policy resolves",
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
    {
      id: "CFG-14-needs-organization",
      title: "Organization-only account with no selected organization",
      action: "profile",
      policy: doc(),
      profile: { hasPersonalAccount: false },
      loginOnly: true,
      expect: { text: /Select an organization/i },
      attribution: "partial — organization-required selector state",
    },
    {
      id: "CFG-16-org-switch-approve",
      title: "Organization switch browser challenge is approved",
      action: "org-switch",
      orgSwitch: "approve",
      fixture: { multiOrganization: true },
      policy: doc(),
      expect: {
        text: /Complete the organization change in your browser\./i,
        textAfter: /Managed Policy Second Org/i,
      },
      attribution: "org — browser approval challenge and successful organization change",
    },
    {
      id: "CFG-17-org-switch-deny",
      title: "Organization switch browser challenge is denied",
      action: "org-switch",
      orgSwitch: "deny",
      fixture: { multiOrganization: true },
      policy: doc(),
      expect: {
        text: /Complete the organization change in your browser\./i,
        textAfter: /The organization policy change was not approved in your browser\./i,
      },
      attribution: "org — denied organization switch message",
    },
    {
      id: "CFG-18-org-switch-cancel",
      title: "Organization switch browser challenge can be cancelled",
      action: "org-switch",
      orgSwitch: "cancel",
      fixture: { multiOrganization: true },
      policy: doc(),
      expect: {
        text: /Complete the organization change in your browser\./i,
        absentAfter: /Complete the organization change in your browser\.|Managed Policy Second Org/i,
        textAfter: /Managed Policy E2E/i,
      },
      attribution: "n/a — cancelled switch keeps current organization",
    },
    {
      id: "CFG-19-byok-actions-hidden",
      title: "disable_client_byok hides BYOK provider actions",
      action: "providers",
      fixture: { byok: true },
      policy: doc({ configuration: configuration({ disable_client_byok: true }) }),
      expect: {
        text: /Your organization restricts local inference credentials/i,
        absent: /Popular providers|Add a custom provider|Sign in with ChatGPT|Change API key/i,
      },
      attribution: "org",
    },
  ]
}

export type ManagedPolicyCatalogEntry = {
  id: string
  title: string
  group: string
  session?: ChatSession
}

export type CloudHistoryScenario = {
  id: string
  title: string
  group: "HIST"
  expected: string
  attribution: string
}

export const cloudHistoryScenarios: CloudHistoryScenario[] = [
  {
    id: "HIST-01-org-history-visibility",
    title: "Authorized organization Cloud history visibility in sidebar and editor",
    group: "HIST",
    expected:
      "Permitted org history shows a nonzero amount and tokens while restricted and denied states hide money; personal and neutral controls pass and raw responses stay unchanged",
    attribution: "org history — packaged sidebar/editor visibility states",
  },
  {
    id: "HIST-02-org-history-scope-reconnect-expiry",
    title: "Organization Cloud history visibility across scope, expiry, and reconnect",
    group: "HIST",
    expected:
      "Organization switching, short policy expiry, and reconnect re-evaluate visibility with no stale amounts and tokens remain visible",
    attribution: "org history — scope, expiry, and reconnect",
  },
  {
    id: "HIST-03-org-history-agent-manager-restore",
    title: "Organization Cloud history visibility in Agent Manager and restored VS Code",
    group: "HIST",
    expected:
      "Agent Manager and restored VS Code windows show only permitted amounts, keep tokens visible, and reevaluate policy without stale values",
    attribution: "org history — Agent Manager and restore",
  },
]

export function cloudHistoryCatalog(): ManagedPolicyCatalogEntry[] {
  return cloudHistoryScenarios.map(({ id, title, group }) => ({ id, title, group }))
}

export const ZSH_SCENARIO_SELECTORS = ["SHELL", "BIN-04-", "CFG-16-", "RL-01-"] as const

const placeholderContext = {
  base: "http://127.0.0.1:1",
  catalogUrl: "http://127.0.0.1:1/mcp/catalog",
  otherUrl: "http://127.0.0.1:1/mcp/other",
}

export function managedPolicyCatalog(): ManagedPolicyCatalogEntry[] {
  const chat = buildChatScenarios(placeholderContext)
  return [
    ...buildUiScenarios().map((item) => ({ id: item.id, title: item.title, group: "CFG" })),
    ...chat.map((item) => ({
      id: item.id,
      title: item.title,
      group: item.group,
      ...(item.session ? { session: item.session } : {}),
    })),
    ...reload.map((item) => ({ id: item.id, title: item.title, group: "RELOAD" })),
  ]
}

export function listManagedPolicyScenarios(selectors?: readonly string[]): ManagedPolicyCatalogEntry[] {
  const catalog = managedPolicyCatalog()
  return selectScenarios(catalog, [...(selectors ?? [])], catalog)
}
