import { describe, expect, test } from "bun:test"
import { v2CaseSupport, v2FixtureOptionsForCase } from "@kilocode/kilo-e2e/managed-policy"
import { listManagedPolicyScenarios } from "@kilocode/kilo-e2e/managed-policy/scenarios"
import { platformFromTarget, runCatalog } from "../script/managed-policy/container"
import type { TuiCaseResult } from "../script/managed-policy/report"

function result(id: string, group: string, title = id): TuiCaseResult {
  return { id, title, group, result: "passed", attribution: "test", screenshots: [] }
}

describe("CLI/TUI container orchestration", () => {
  test("derives Docker platform strings from build target names", () => {
    expect(platformFromTarget("linux-arm64")).toBe("linux/arm64")
    expect(platformFromTarget("linux-x64")).toBe("linux/amd64")
    expect(platformFromTarget("custom")).toBe("custom")
  })

  test("runCatalog handles N/A cases, missing definitions, runner dispatch, grouping, and output order", async () => {
    const all = listManagedPolicyScenarios([])
    const notApplicable = all.find((entry) => v2CaseSupport(entry.id).status === "not_applicable")
    const withOptions = all.find(
      (entry) =>
        entry.group !== "CFG" &&
        entry.group !== "RELOAD" &&
        Object.keys(v2FixtureOptionsForCase(entry.id, entry.session)).length > 0,
    )
    expect(notApplicable).toBeDefined()
    expect(withOptions).toBeDefined()
    const pick = (id: string) => {
      const entry = all.find((row) => row.id === id)
      if (!entry) throw new Error(`Missing catalog entry ${id}`)
      return entry
    }
    const entries = [
      pick("CFG-01-byok"),
      { id: "MISSING-UI-UNKNOWN", title: "Missing UI", group: "CFG" },
      notApplicable!,
      pick("RL-01-reload-policy-ui"),
      pick("BIN-01-neutral"),
      pick("BIN-02-allow"),
      withOptions!,
      { id: "MISSING-CHAT-UNKNOWN", title: "Missing chat", group: "BIN" },
    ]
    const uiCalls: string[] = []
    const reloadCalls: string[] = []
    const chatCalls: { options: unknown; ids: string[] }[] = []
    const out: TuiCaseResult[] = []
    await runCatalog(out, {
      entries,
      runners: {
        runUiCase: async (scenario, cases) => {
          uiCalls.push(scenario.id)
          cases.push(result(scenario.id, "CFG"))
        },
        runReloadCase: async (entry, cases) => {
          reloadCalls.push(entry.id)
          cases.push(result(entry.id, "RELOAD"))
        },
        runChatGroup: async (input) => {
          chatCalls.push({ options: input.options, ids: input.scenarios.map((scenario) => scenario.id) })
          for (const scenario of input.scenarios) input.cases.push(result(scenario.id, scenario.group))
        },
      },
    })
    expect(out.map((row) => row.id)).toEqual(entries.map((row) => row.id))
    expect(uiCalls).toEqual(["CFG-01-byok"])
    expect(reloadCalls).toEqual(["RL-01-reload-policy-ui"])
    expect(chatCalls).toHaveLength(2)
    expect(chatCalls[0]?.ids).toEqual(["BIN-01-neutral", "BIN-02-allow"])
    expect(chatCalls[1]?.ids).toEqual([withOptions!.id])
    expect(out.find((row) => row.id === notApplicable!.id)?.result).toBe("not_applicable")
    expect(out.find((row) => row.id === "MISSING-UI-UNKNOWN")).toMatchObject({
      result: "failed",
      error: "Missing UI scenario definition for MISSING-UI-UNKNOWN",
    })
    expect(out.find((row) => row.id === "MISSING-CHAT-UNKNOWN")).toMatchObject({
      result: "failed",
      error: "Missing chat scenario definition for MISSING-CHAT-UNKNOWN",
    })
    for (const entry of entries) {
      if (entry.id.startsWith("MISSING-")) continue
      if (entry.id === notApplicable!.id) continue
      expect(out.find((row) => row.id === entry.id)?.result, entry.id).toBe("passed")
    }
  })

  test("runCatalog records a failure when a dispatched runner returns no case result", async () => {
    const entry = listManagedPolicyScenarios(["BIN-01-neutral"])[0]!
    const out: TuiCaseResult[] = []
    await runCatalog(out, {
      entries: [entry],
      runners: {
        runChatGroup: async () => {},
      },
    })
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({
      id: "BIN-01-neutral",
      result: "failed",
      error: "Scenario BIN-01-neutral produced no result",
    })
  })
})
