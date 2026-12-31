import { describe, expect, test } from "bun:test"
import { resolveManagedPolicyContext } from "../src/managed-policy/context"
import { buildManagedPolicyManifest } from "../src/managed-policy/manifest"
import {
  buildChatScenarios,
  buildUiScenarios,
  cloudHistoryCatalog,
  listManagedPolicyScenarios,
  managedPolicyCatalog,
  ZSH_SCENARIO_SELECTORS,
} from "../src/managed-policy/scenarios"
import { parseSelector, selectScenarios } from "../src/managed-policy/selector"
import {
  V2_TOOL_SUPPORT,
  v2ArgumentAliases,
  v2CaseSupport,
  v2FixtureOptionsForCase,
  v2ToolNames,
  v2ToolSchema,
  v2ToolSupportIssues,
} from "../src/managed-policy/v2-compat"

describe("managed policy catalog and selector", () => {
  test("preserves the 106-case Bash and 11-case zsh matrices", () => {
    const catalog = managedPolicyCatalog()
    expect(catalog).toHaveLength(106)
    expect(new Set(catalog.map((row) => row.id)).size).toBe(106)
    const groups = Object.fromEntries(
      Object.entries(Object.groupBy(catalog, (row) => row.group)).map(([key, rows]) => [key, rows?.length]),
    )
    expect(groups).toEqual({
      CFG: 18,
      BIN: 23,
      TOOL: 18,
      SHELL: 8,
      KEYS: 4,
      MCP: 26,
      CUSTOM: 3,
      CUSTOMER: 2,
      RELOAD: 4,
    })
    const history = cloudHistoryCatalog()
    expect(history).toHaveLength(3)
    expect(history.every((row) => row.group === "HIST")).toBe(true)
    expect(catalog.some((row) => row.group === "HIST")).toBe(false)

    const zsh = listManagedPolicyScenarios(ZSH_SCENARIO_SELECTORS)
    expect(zsh).toHaveLength(11)
    expect(new Set(zsh.map((row) => row.id)).size).toBe(11)
    expect(zsh.map((row) => row.id)).toContain("CFG-16-org-switch-approve")
    expect(zsh.map((row) => row.id)).toContain("BIN-04-ask")
    expect(zsh.map((row) => row.id)).toContain("SH-03-command-deny")
    expect(zsh.map((row) => row.id)).toContain("RL-01-reload-policy-ui")
    expect(zsh.some((row) => row.group === "MCP")).toBe(false)
  })

  test("keeps the M5 customer cases and later v1 catalog behavior", () => {
    const chat = buildChatScenarios({
      base: "http://127.0.0.1:1",
      catalogUrl: "http://127.0.0.1:1/mcp/catalog",
      otherUrl: "http://127.0.0.1:1/mcp/other",
    })
    const customer = chat.filter((row) => row.group === "CUSTOMER")
    expect(customer.map((row) => row.id)).toEqual(["CUS-01-git-allow", "CUS-02-get-content-strictest-ask"])
    expect(customer[0]?.expect.kind).toBe("success")
    expect(customer[1]?.expect.kind).toBe("prompt")
    expect(customer[1]?.expect.match.source).toBe(
      "Your organization requires a one-time approval for this action\\.",
    )
    for (const row of customer) {
      const policy = row.policy
      expect(policy.kind).toBe("document")
      if (policy.kind !== "document") continue
      expect(policy.layers?.[0]?.shell).toMatchObject({ allowed_shells: ["bash", "zsh", "powershell"] })
    }
    const shell = chat.find((row) => row.id === "SH-03-command-deny")
    expect(shell?.policy).toMatchObject({
      kind: "document",
      layers: [{ shell: { allowed_shells: ["bash", "dash", "ksh", "sh", "zsh", "powershell"] } }],
    })
    expect(buildUiScenarios()).toHaveLength(18)
    expect(managedPolicyCatalog().filter((row) => row.group === "TOOL")).toHaveLength(18)
  })

  test("lists and filters exact IDs, groups, and trailing-dash prefixes unchanged", () => {
    expect(listManagedPolicyScenarios()).toHaveLength(106)
    const cfg = listManagedPolicyScenarios(["CFG"])
    expect(cfg).toHaveLength(18)
    expect(cfg.every((row) => row.group === "CFG")).toBe(true)
    expect(listManagedPolicyScenarios(["BIN-04-"]).map((row) => row.id)).toEqual(["BIN-04-ask"])
    expect(listManagedPolicyScenarios(["RL-01-"]).map((row) => row.id)).toEqual(["RL-01-reload-policy-ui"])
    expect(
      listManagedPolicyScenarios(["SH-07-shell-rule-order-allow-then-deny", "RELOAD"]).map((row) => row.id),
    ).toEqual([
      "SH-07-shell-rule-order-allow-then-deny",
      "RL-01-reload-policy-ui",
      "RL-02-reload-dollars",
      "RL-03-policy-revision-mid-prompt",
      "RL-04-reload-unrestricted",
    ])
    expect(listManagedPolicyScenarios(ZSH_SCENARIO_SELECTORS)).toHaveLength(11)
    expect(() => listManagedPolicyScenarios(["nope"])).toThrow("Unknown scenario selector")
    expect(() => listManagedPolicyScenarios(["BIN-04"])).toThrow("Unknown scenario selector")
  })

  test("keeps selector parsing and selection deterministic", () => {
    const items = [
      { id: "BIN-01-neutral", group: "BIN" },
      { id: "BIN-12-rule-allow", group: "BIN" },
      { id: "MCP-01-baseline", group: "MCP" },
      { id: "CFG-01-byok", group: "CFG" },
    ]
    expect(parseSelector(" BIN-01-neutral , MCP , BIN-01-neutral ")).toEqual(["BIN-01-neutral", "MCP"])
    expect(selectScenarios(items, ["BIN-12-"]).map((row) => row.id)).toEqual(["BIN-12-rule-allow"])
    expect(selectScenarios(items, ["CFG"]).map((row) => row.id)).toEqual(["CFG-01-byok"])
    expect(selectScenarios(items, ["CFG", "BIN"]).map((row) => row.id)).toEqual([
      "BIN-01-neutral",
      "BIN-12-rule-allow",
      "CFG-01-byok",
    ])
    expect(() => selectScenarios(items, ["missing"])).toThrow("Unknown scenario selector")
  })

  test("builds a deterministic 106-case manifest digest", () => {
    const first = buildManagedPolicyManifest()
    const second = buildManagedPolicyManifest()
    expect(first.digest).toBe(second.digest)
    expect(first.matrix).toEqual({ bash: 106, zsh: 11 })
    expect(first.cases).toHaveLength(106)
    expect(first.history).toHaveLength(3)
    expect(first.cases.map((row) => row.id)).toEqual(managedPolicyCatalog().map((row) => row.id))
  })

  test("replaces context tokens in one pass without interpreting replacement patterns", () => {
    const context = {
      base: "http://127.0.0.1:4100/$&/$1",
      catalogUrl: "http://127.0.0.1:4101/mcp/catalog/$$",
      otherUrl: "http://127.0.0.1:4101/mcp/other/$'",
      workspace: "/tmp/work/$`",
      root: "/tmp/$0",
    }
    const value = resolveManagedPolicyContext(
      {
        policy: { url: "$MCP_CATALOG_URL", other: "$MCP_OTHER_URL", command: "cat $WS/file" },
        steps: [{ args: { url: "$BASE/docs", filePath: "$ROOT/outside.txt", literal: "$UNKNOWN" } }],
      },
      context,
    )
    expect(value).toEqual({
      policy: {
        url: context.catalogUrl,
        other: context.otherUrl,
        command: `cat ${context.workspace}/file`,
      },
      steps: [{ args: { url: `${context.base}/docs`, filePath: `${context.root}/outside.txt`, literal: "$UNKNOWN" } }],
    })
  })

  test("maps every catalog tool to v2 names, arguments, and fixture options", () => {
    const manifest = buildManagedPolicyManifest()
    expect(v2ToolSupportIssues(manifest.cases)).toEqual([])
    expect(Object.values(V2_TOOL_SUPPORT).length).toBeGreaterThan(20)
    expect(v2ToolNames("bash")).toEqual(["shell"])
    expect(v2ToolNames("task")).toEqual(["subagent"])
    expect(v2ToolNames("read")).toEqual(["read"])
    expect(v2ToolNames("list_mcp_resources")).toEqual([
      "kilo_list_mcp_resources",
      "opencode_list_mcp_resources",
    ])
    expect(v2ToolNames("lsp")).toEqual([])
    expect(v2ToolNames("mcp:catalog/search")).toEqual(["catalog_search"])
    expect(v2ArgumentAliases("read")).toEqual({ filePath: "path" })
    expect(v2ArgumentAliases("edit")).toEqual({ filePath: "path" })
    expect(v2ArgumentAliases("write")).toEqual({ filePath: "path" })
    expect(v2ArgumentAliases("skill")).toEqual({ name: "id" })
    expect(v2FixtureOptionsForCase("MCP-20-stdio-url-rule-fallback")).toEqual({ stdioMcp: true })
    expect(v2FixtureOptionsForCase("MCP-35-code-mode-nested")).toEqual({ mcpCodeMode: true })
    expect(v2FixtureOptionsForCase("CUSTOM-01-plugin-allow", "custom-tools")).toEqual({ customTools: true })
    expect(v2FixtureOptionsForCase("BIN-15-apply-patch-deny", "apply-patch")).toEqual({ applyPatch: true })
    expect(v2FixtureOptionsForCase("BIN-03-local-ask-org-allow", "local-permissions")).toEqual({
      localPermission: { read: "ask", grep: { hello: "deny" }, bash: { "echo local-deny": "deny" } },
    })
    expect(V2_TOOL_SUPPORT.read?.direct).toBe(true)
    expect(V2_TOOL_SUPPORT.execute?.direct).toBe(true)
    expect(V2_TOOL_SUPPORT.lint_plugin?.direct).toBe(true)
    for (const tool of ["generate_image", "agent_manager", "kilo_local_recall", "list_mcp_resources", "read_mcp_resource"]) {
      expect(V2_TOOL_SUPPORT[tool]?.direct).toBe(false)
      expect(V2_TOOL_SUPPORT[tool]?.unavailable).toBeTruthy()
    }
    for (const id of [
      "TOOL-generate-image-deny",
      "TOOL-agent-manager-deny",
      "TOOL-recall-deny",
      "MCP-26-resource-list-deny",
      "MCP-27-resource-list-ask",
      "MCP-28-resource-read-deny-operation",
      "MCP-29-resource-read-deny-read",
      "MCP-30-resource-read-allow",
      "MCP-31-resource-read-ask",
      "BIN-25-local-ask-revalidation",
    ]) {
      expect(v2CaseSupport(id).status).toBe("not_applicable")
      expect(v2CaseSupport(id).reason).toBeTruthy()
    }
    const question = v2ToolSchema("question") as unknown as {
      properties: { questions: { items: { required: string[]; properties: { options: { items: { required: string[] } } } } } }
    }
    expect(question.properties.questions.items.required).toEqual(expect.arrayContaining(["question", "header", "options"]))
    expect(question.properties.questions.items.properties.options.items.required).toEqual(
      expect.arrayContaining(["label", "description"]),
    )
  })
})
