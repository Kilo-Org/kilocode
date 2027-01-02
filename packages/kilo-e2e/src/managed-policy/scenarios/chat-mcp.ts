import { blocked, doc, done, fallbackBlocked, mcp, oneTime, scenario, tools } from "./helpers"
import type { ChatContext, ChatScenario } from "./types"

export function mcpCoreScenarios(context: ChatContext): ChatScenario[] {
  return [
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

export function mcpRuleOrderScenarios(): ChatScenario[] {
  return [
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
  ]
}

export function mcpExtendedScenarios(context: ChatContext): ChatScenario[] {
  return [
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
  ]
}
