import type { FixtureOptions } from "./types"

export type V2ToolSupport = {
  name: string
  aliases?: string[]
  required?: string[]
  argumentAliases?: Record<string, string>
  direct: boolean
  unavailable?: string
  note?: string
}

export type V2CaseSupport = {
  status: "supported" | "not_applicable" | "requires_fixture_options"
  reason?: string
  fixtureOptions?: FixtureOptions
  note?: string
}

export type V2ToolSchema = {
  type: "object"
  properties?: Record<string, unknown>
  required?: string[]
}

const mcpResourceCodeMode =
  "v2 registers MCP resource tools only inside Code Mode (branded kilo_*, source opencode_*)."

export const V2_TOOL_SUPPORT: Record<string, V2ToolSupport> = {
  read: { name: "read", direct: true, required: ["path"], argumentAliases: { filePath: "path" } },
  edit: {
    name: "edit",
    direct: true,
    required: ["path", "oldString", "newString"],
    argumentAliases: { filePath: "path" },
  },
  write: { name: "write", direct: true, required: ["path", "content"], argumentAliases: { filePath: "path" } },
  apply_patch: { name: "patch", direct: true, required: ["patchText"] },
  bash: { name: "shell", direct: true, required: ["command"] },
  task: {
    name: "subagent",
    direct: true,
    required: ["agent", "description", "prompt"],
    note: "Synthesized arguments use the general agent.",
  },
  skill: { name: "skill", direct: true, required: ["id"], argumentAliases: { name: "id" } },
  glob: { name: "glob", direct: true, required: ["pattern"] },
  grep: { name: "grep", direct: true, required: ["pattern"] },
  webfetch: { name: "webfetch", direct: true, required: ["url"] },
  websearch: { name: "websearch", direct: true, required: ["query"] },
  question: { name: "question", direct: true, required: ["questions"] },
  todowrite: { name: "todowrite", direct: true, required: ["todos"] },
  browser_open: {
    name: "browser_open",
    direct: true,
    required: ["url"],
    note: "Enabled by the fixture browser broker endpoint.",
  },
  notebook_read: {
    name: "notebook_read",
    direct: true,
    required: ["path"],
    note: "Enabled by the fixture notebook broker endpoint.",
  },
  generate_image: {
    name: "generate_image",
    direct: false,
    required: ["prompt"],
    unavailable: "v2 registers generate_image only as a Code Mode-only tool.",
  },
  agent_manager: {
    name: "agent_manager",
    direct: false,
    required: ["action"],
    unavailable: "v2 registers agent_manager only as a Code Mode-only tool that also needs KILO_AGENT_MANAGER_HOST=1.",
  },
  board_read: {
    name: "board_read",
    direct: false,
    unavailable: "v2 advertises board_read only while an active shared board session has another participant.",
  },
  semantic_search: {
    name: "semantic_search",
    direct: true,
    required: ["query"],
    note: "Enabled by the fixture indexing config.",
  },
  kilo_local_recall: {
    name: "kilo_local_recall",
    direct: false,
    required: ["mode"],
    unavailable: "v2 registers kilo_local_recall only as a Code Mode-only tool under permission action recall.",
  },
  list_mcp_resources: {
    name: "kilo_list_mcp_resources",
    aliases: ["opencode_list_mcp_resources"],
    direct: false,
    unavailable: mcpResourceCodeMode,
  },
  read_mcp_resource: {
    name: "kilo_read_mcp_resource",
    aliases: ["opencode_read_mcp_resource"],
    direct: false,
    required: ["server", "uri"],
    unavailable: mcpResourceCodeMode,
  },
  list_mcp_resource_templates: {
    name: "",
    direct: false,
    unavailable: "v2 has no list_mcp_resource_templates tool; list_mcp_resources returns resources and templates.",
  },
  execute: { name: "execute", direct: true, required: ["code"] },
  lint_plugin: { name: "lint_plugin", direct: true, note: "Requires the fixture customTools option." },
  lint_file: { name: "lint_file", direct: true, note: "Requires the workspace .kilo2/plugins project plugin." },
  lint_plugin_local: {
    name: "lint_plugin_local",
    direct: true,
    note: "Requires the workspace .kilo2/plugins project plugin.",
  },
  list: { name: "", direct: false, unavailable: "Neither v1 nor v2 registers a list tool; the case is marked notApplicableWhenMissing." },
  todoread: { name: "", direct: false, unavailable: "Neither v1 nor v2 registers a todoread tool; the case is marked notApplicableWhenMissing." },
  lsp: { name: "", direct: false, unavailable: "v2 registers no lsp tool." },
  notify_user: { name: "", direct: false, unavailable: "v2 registers no notify_user tool." },
  compact: { name: "", direct: false, unavailable: "v2 registers no compact tool." },
  repo_overview: { name: "", direct: false, unavailable: "v2 registers no repo_overview tool." },
  cron_list: {
    name: "cron_list",
    direct: false,
    unavailable: "v2 registers cron_list only as a Code Mode-only tool without a permission assertion.",
  },
}

const v2ToolSchemas: Record<string, V2ToolSchema> = {
  read: {
    type: "object",
    properties: { path: { type: "string" }, offset: { type: "number" }, limit: { type: "number" } },
    required: ["path"],
  },
  edit: {
    type: "object",
    properties: { path: { type: "string" }, oldString: { type: "string" }, newString: { type: "string" } },
    required: ["path", "oldString", "newString"],
  },
  write: {
    type: "object",
    properties: { path: { type: "string" }, content: { type: "string" } },
    required: ["path", "content"],
  },
  patch: { type: "object", properties: { patchText: { type: "string" } }, required: ["patchText"] },
  shell: {
    type: "object",
    properties: { command: { type: "string" }, description: { type: "string" } },
    required: ["command"],
  },
  subagent: {
    type: "object",
    properties: { agent: { type: "string" }, description: { type: "string" }, prompt: { type: "string" } },
    required: ["agent", "description", "prompt"],
  },
  skill: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  glob: { type: "object", properties: { pattern: { type: "string" } }, required: ["pattern"] },
  grep: { type: "object", properties: { pattern: { type: "string" } }, required: ["pattern"] },
  webfetch: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
  websearch: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  question: {
    type: "object",
    properties: {
      questions: {
        type: "array",
        items: {
          type: "object",
          properties: {
            question: { type: "string" },
            header: { type: "string" },
            options: {
              type: "array",
              items: {
                type: "object",
                properties: { label: { type: "string" }, description: { type: "string" } },
                required: ["label", "description"],
              },
            },
          },
          required: ["question", "header", "options"],
        },
      },
    },
    required: ["questions"],
  },
  todowrite: {
    type: "object",
    properties: {
      todos: {
        type: "array",
        items: {
          type: "object",
          properties: { content: { type: "string" }, status: { type: "string" } },
          required: ["content", "status"],
        },
      },
    },
    required: ["todos"],
  },
  browser_open: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
  notebook_read: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  generate_image: { type: "object", properties: { prompt: { type: "string" } }, required: ["prompt"] },
  agent_manager: {
    type: "object",
    properties: { action: { type: "string", enum: ["list"] } },
    required: ["action"],
  },
  semantic_search: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  kilo_local_recall: {
    type: "object",
    properties: { mode: { type: "string", enum: ["search"] }, query: { type: "string" } },
    required: ["mode"],
  },
  kilo_list_mcp_resources: { type: "object", properties: { server: { type: "string" } } },
  kilo_read_mcp_resource: {
    type: "object",
    properties: { server: { type: "string" }, uri: { type: "string" } },
    required: ["server", "uri"],
  },
  execute: { type: "object", properties: { code: { type: "string" } }, required: ["code"] },
  lint_plugin: { type: "object", properties: {} },
  lint_file: { type: "object", properties: {} },
  lint_plugin_local: { type: "object", properties: {} },
}

const localPermissions: FixtureOptions["localPermission"] = {
  read: "ask",
  grep: { hello: "deny" },
  bash: { "echo local-deny": "deny" },
}

const caseSupportOverrides: Record<string, V2CaseSupport> = {
  "TOOL-lsp-deny": { status: "not_applicable", reason: V2_TOOL_SUPPORT.lsp.unavailable! },
  "TOOL-notify-deny": { status: "not_applicable", reason: V2_TOOL_SUPPORT.notify_user.unavailable! },
  "TOOL-compact-deny": { status: "not_applicable", reason: V2_TOOL_SUPPORT.compact.unavailable! },
  "TOOL-repo-overview-deny": { status: "not_applicable", reason: V2_TOOL_SUPPORT.repo_overview.unavailable! },
  "TOOL-cron-list-deny": { status: "not_applicable", reason: V2_TOOL_SUPPORT.cron_list.unavailable! },
  "TOOL-board-read-deny": { status: "not_applicable", reason: V2_TOOL_SUPPORT.board_read.unavailable! },
  "TOOL-generate-image-deny": { status: "not_applicable", reason: V2_TOOL_SUPPORT.generate_image.unavailable! },
  "TOOL-agent-manager-deny": { status: "not_applicable", reason: V2_TOOL_SUPPORT.agent_manager.unavailable! },
  "TOOL-recall-deny": { status: "not_applicable", reason: V2_TOOL_SUPPORT.kilo_local_recall.unavailable! },
  "MCP-26-resource-list-deny": { status: "not_applicable", reason: V2_TOOL_SUPPORT.list_mcp_resources.unavailable! },
  "MCP-27-resource-list-ask": { status: "not_applicable", reason: V2_TOOL_SUPPORT.list_mcp_resources.unavailable! },
  "MCP-28-resource-read-deny-operation": { status: "not_applicable", reason: V2_TOOL_SUPPORT.read_mcp_resource.unavailable! },
  "MCP-29-resource-read-deny-read": { status: "not_applicable", reason: V2_TOOL_SUPPORT.read_mcp_resource.unavailable! },
  "MCP-30-resource-read-allow": { status: "not_applicable", reason: V2_TOOL_SUPPORT.read_mcp_resource.unavailable! },
  "MCP-31-resource-read-ask": { status: "not_applicable", reason: V2_TOOL_SUPPORT.read_mcp_resource.unavailable! },
  "BIN-25-local-ask-revalidation": { status: "not_applicable", reason: V2_TOOL_SUPPORT.read_mcp_resource.unavailable! },
  "MCP-32-resource-templates-deny": {
    status: "not_applicable",
    reason: V2_TOOL_SUPPORT.list_mcp_resource_templates.unavailable!,
  },
  "MCP-33-resource-templates-ask": {
    status: "not_applicable",
    reason: V2_TOOL_SUPPORT.list_mcp_resource_templates.unavailable!,
  },
  "MCP-34-resource-templates-allow": {
    status: "not_applicable",
    reason: V2_TOOL_SUPPORT.list_mcp_resource_templates.unavailable!,
  },
  "MCP-20-stdio-url-rule-fallback": {
    status: "requires_fixture_options",
    fixtureOptions: { stdioMcp: true },
    reason: "The local MCP server is the fixture's stdio script.",
  },
  "MCP-35-code-mode-nested": {
    status: "requires_fixture_options",
    fixtureOptions: { mcpCodeMode: true },
    reason: "MCP tools must stay in Code Mode for the tools.catalog.* script.",
  },
  "CUSTOM-01-plugin-allow": {
    status: "requires_fixture_options",
    fixtureOptions: { customTools: true },
    reason: "The fixture plugin directory registers the plugin-source custom tool.",
  },
  "CUSTOM-02-project-allow": {
    status: "requires_fixture_options",
    fixtureOptions: { customTools: true },
    reason: "The workspace .kilo2/plugins directory registers the project-source custom tool.",
  },
  "CUSTOM-03-fallback-deny": {
    status: "requires_fixture_options",
    fixtureOptions: { customTools: true },
    reason: "The workspace .kilo2/plugins directory registers the project custom tool.",
  },
  "SH-09-uncertain": {
    status: "supported",
    note: "v2 scans nested substitutions as command segments; the fallback-deny expectation still holds.",
  },
}

export function v2ToolSchema(tool: string) {
  if (tool.startsWith("mcp:")) return { type: "object", properties: {} } satisfies V2ToolSchema
  return v2ToolSchemas[V2_TOOL_SUPPORT[tool]?.name ?? tool]
}

export function v2ToolNames(tool: string) {
  if (tool.startsWith("mcp:")) return [tool.replace(/^mcp:([^/]+)\//, "$1_")]
  const support = V2_TOOL_SUPPORT[tool]
  if (!support?.name) return []
  return [support.name, ...(support.aliases ?? [])]
}

export function v2ArgumentAliases(tool: string) {
  return V2_TOOL_SUPPORT[tool]?.argumentAliases ?? {}
}

export function v2CaseSupport(caseId: string): V2CaseSupport {
  return caseSupportOverrides[caseId] ?? { status: "supported" }
}

export function v2AllCaseSupport(cases: ReadonlyArray<{ id: string }>): Record<string, V2CaseSupport> {
  return Object.fromEntries(cases.map((row) => [row.id, v2CaseSupport(row.id)]))
}

export function v2FixtureOptionsForCase(caseId: string, session?: string): FixtureOptions {
  const sessionOptions: FixtureOptions =
    session === "local-permissions"
      ? { localPermission: localPermissions }
      : session === "apply-patch"
        ? { applyPatch: true }
        : session === "custom-tools"
          ? { customTools: true }
          : {}
  const override = v2CaseSupport(caseId).fixtureOptions ?? {}
  return { ...sessionOptions, ...override }
}

export function v2ToolSupportIssues(cases: ReadonlyArray<{ id: string; kind: string; notApplicableWhenMissing?: boolean; steps?: ReadonlyArray<{ kind: string; tool?: string }> }>) {
  const issues: string[] = []
  for (const row of cases) {
    if (row.kind !== "chat") continue
    for (const step of row.steps ?? []) {
      if (step.kind !== "tool" || !step.tool) continue
      if (step.tool.startsWith("mcp:")) continue
      const support = V2_TOOL_SUPPORT[step.tool]
      if (!support) {
        issues.push(`${row.id}: tool ${step.tool} has no v2 tool mapping`)
        continue
      }
      if (
        (support.unavailable || !support.direct) &&
        !row.notApplicableWhenMissing &&
        v2CaseSupport(row.id).status !== "not_applicable"
      ) {
        issues.push(`${row.id}: tool ${step.tool} is unavailable or Code Mode-only in v2 but the case is not marked not_applicable`)
      }
    }
  }
  return issues
}
