import { describe, expect, test } from "bun:test"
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
})
