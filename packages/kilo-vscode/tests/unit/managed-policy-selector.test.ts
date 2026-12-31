import { describe, expect, it } from "bun:test"
import {
  filterScenarios,
  parseSelector,
  selectScenarios,
  validateSelector,
  type Selectable,
} from "../managed-policy-e2e/selector"

const scenarios: Selectable[] = [
  { id: "BIN-01-neutral", group: "BIN" },
  { id: "BIN-12-rule-allow", group: "BIN" },
  { id: "MCP-01-baseline", group: "MCP" },
  { id: "CFG-01-byok", group: "CFG" },
]

describe("managed policy selector", () => {
  it("trims tokens and removes duplicates", () => {
    expect(parseSelector(" BIN-01-neutral , MCP , BIN-01-neutral ")).toEqual(["BIN-01-neutral", "MCP"])
    expect(parseSelector(undefined)).toEqual([])
  })

  it("rejects empty tokens", () => {
    expect(() => parseSelector("BIN-01-neutral,")).toThrow("empty token")
    expect(() => parseSelector("BIN,,MCP")).toThrow("empty token")
  })

  it("rejects unknown selectors", () => {
    expect(() => validateSelector(["typo"], scenarios)).toThrow("Unknown scenario selector")
    expect(() => validateSelector(["BIN-12"], scenarios)).toThrow("Unknown scenario selector")
  })

  it("validates groups, exact ids, and trailing-dash prefixes", () => {
    expect(() => validateSelector(["BIN", "CFG-01-byok", "MCP-"], scenarios)).not.toThrow()
    expect(filterScenarios(scenarios, ["BIN"]).map((item) => item.id)).toEqual(["BIN-01-neutral", "BIN-12-rule-allow"])
    expect(filterScenarios(scenarios, ["BIN-12-"]).map((item) => item.id)).toEqual(["BIN-12-rule-allow"])
  })

  it("fails when a selector matches no scenarios", () => {
    const uiOnly = scenarios.filter((item) => item.group === "CFG")
    expect(() => selectScenarios(uiOnly, ["MCP"], scenarios)).toThrow("matched no scenarios")
  })
})
