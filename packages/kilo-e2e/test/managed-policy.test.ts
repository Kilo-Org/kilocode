import { describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as compatFixture from "../../kilo-vscode/tests/managed-policy-e2e/fixture"
import * as compatScenarios from "../../kilo-vscode/tests/managed-policy-e2e/scenarios"
import * as compatSelector from "../../kilo-vscode/tests/managed-policy-e2e/selector"
import {
  applyPatchModel,
  managedPolicyModelCatalog,
  prepareWorkspace,
  startManagedPolicyFixture,
} from "../src/managed-policy/fixture"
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

    const zsh = catalog.filter((row) =>
      ZSH_SCENARIO_SELECTORS.some(
        (token) => token === row.id || token === row.group || (token.endsWith("-") && row.id.startsWith(token)),
      ),
    )
    expect(zsh).toHaveLength(11)
    expect(new Set(zsh.map((row) => row.id)).size).toBe(11)
    expect(zsh.map((row) => row.id)).toContain("CFG-16-org-switch-approve")
    expect(zsh.map((row) => row.id)).toContain("BIN-04-ask")
    expect(zsh.map((row) => row.id)).toContain("SH-03-command-deny")
    expect(zsh.map((row) => row.id)).toContain("RL-01-reload-policy-ui")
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

  test("keeps selector parsing and selection behavior", () => {
    const items = [
      { id: "BIN-01-neutral", group: "BIN" },
      { id: "BIN-12-rule-allow", group: "BIN" },
      { id: "MCP-01-baseline", group: "MCP" },
      { id: "CFG-01-byok", group: "CFG" },
    ]
    expect(parseSelector(" BIN-01-neutral , MCP , BIN-01-neutral ")).toEqual(["BIN-01-neutral", "MCP"])
    expect(selectScenarios(items, ["BIN-12-"]).map((row) => row.id)).toEqual(["BIN-12-rule-allow"])
    expect(selectScenarios(items, ["CFG"]).map((row) => row.id)).toEqual(["CFG-01-byok"])
    expect(() => selectScenarios(items, ["missing"])).toThrow("Unknown scenario selector")
  })
})

describe("managed policy neutral module compatibility", () => {
  test("legacy VS Code import paths resolve to the same shared exports", () => {
    expect(compatSelector.parseSelector).toBe(parseSelector)
    expect(compatSelector.selectScenarios).toBe(selectScenarios)
    expect(compatScenarios.buildChatScenarios).toBe(buildChatScenarios)
    expect(compatScenarios.buildUiScenarios).toBe(buildUiScenarios)
    expect(compatScenarios.managedPolicyCatalog).toBe(managedPolicyCatalog)
    expect(compatScenarios.ZSH_SCENARIO_SELECTORS).toBe(ZSH_SCENARIO_SELECTORS)
    expect(compatFixture.startManagedPolicyFixture).toBe(startManagedPolicyFixture)
    expect(compatFixture.prepareWorkspace).toBe(prepareWorkspace)
    expect(compatScenarios.managedPolicyCatalog()).toEqual(managedPolicyCatalog())
  })
})

describe("managed policy fixture in the neutral module", () => {
  function stdioFixture(config: unknown): string | undefined {
    if (!config || typeof config !== "object" || !("mcp" in config)) return undefined
    const mcp = config.mcp
    if (!mcp || typeof mcp !== "object" || !("local" in mcp)) return undefined
    const local = mcp.local
    if (!local || typeof local !== "object" || !("command" in local) || !Array.isArray(local.command)) return undefined
    return typeof local.command[1] === "string" ? local.command[1] : undefined
  }

  test("uses boundary home isolation and a GPT-family model for apply-patch sessions", () => {
    const dir = mkdtempSync(join(tmpdir(), "kilo-policy-fixture-"))
    const home = join(dir, "home")
    const patchHome = join(dir, "patch-home")
    const fixture = startManagedPolicyFixture({ home, workspace: join(dir, "workspace") })
    const patch = startManagedPolicyFixture({
      home: patchHome,
      workspace: join(dir, "patch-workspace"),
      options: { applyPatch: true },
    })
    try {
      expect(fixture.env.HOME).toBe(home)
      expect(fixture.env.USERPROFILE).toBe(home)
      expect(fixture.env.APPDATA).toBe(join(home, "AppData", "Roaming"))
      expect(fixture.env.LOCALAPPDATA).toBe(join(home, "AppData", "Local"))
      expect(fixture.env.KILO_TEST_HOME).toBeUndefined()
      expect(fixture.env.KILO_NO_DAEMON).toBeUndefined()
      expect(JSON.parse(fixture.env.KILO_CONFIG_CONTENT).model).toBe("kilo/kilo-auto/free")
      expect(JSON.parse(patch.env.KILO_CONFIG_CONTENT).model).toBe(applyPatchModel)
      expect(managedPolicyModelCatalog().map((model) => model.id)).toEqual(["kilo-auto/free"])
      expect(managedPolicyModelCatalog(true).map((model) => model.id)).toEqual(["kilo-auto/free", "gpt-5-codex"])
      expect(managedPolicyModelCatalog(true).find((model) => model.id === "gpt-5-codex")?.opencode?.family).toBe("gpt")
      expect(existsSync(join(home, "config", "kilo", "kilo.json"))).toBe(false)
      expect(JSON.parse(readFileSync(join(patchHome, "config", "kilo", "kilo.json"), "utf8"))).toEqual({
        model: applyPatchModel,
      })
    } finally {
      patch.stop()
      fixture.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("starts loopback servers and resolves the default stdio MCP fixture", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kilo-policy-fixture-"))
    const fixture = startManagedPolicyFixture({
      home: join(dir, "home"),
      workspace: join(dir, "workspace"),
      options: { stdioMcp: true },
    })
    try {
      const entry = stdioFixture(JSON.parse(fixture.env.KILO_CONFIG_CONTENT))
      if (!entry) throw new Error("Missing stdio MCP fixture command")
      expect(existsSync(entry)).toBe(true)
      expect(entry.replaceAll("\\", "/")).toEndWith("packages/opencode/test/fixture/mcp-lifecycle-stdio.ts")
      const response = await fetch(`${fixture.serverBase}/api/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: "Bearer invalid", "content-type": "application/json" },
        body: JSON.stringify({ messages: [] }),
      })
      expect(response.status).toBe(401)
      expect(fixture.modelRequests()).toBe(1)
    } finally {
      fixture.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
