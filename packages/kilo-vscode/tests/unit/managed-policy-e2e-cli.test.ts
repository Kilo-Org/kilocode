import { describe, expect, it } from "bun:test"
import { artifactsRoot, helpText, parseArgs } from "../../tests/managed-policy-e2e/cli"
import { UsageError } from "../../tests/managed-policy-e2e/errors"
import { formatList, listScenarios, resolveSelection } from "../../tests/managed-policy-e2e/selection"

describe("VS Code managed-policy CLI parsing", () => {
  it("parses flags, positional selectors, and --only tokens", () => {
    const options = parseArgs(
      [
        "--no-build",
        "--native",
        "--artifacts",
        "/tmp/artifacts",
        "--platform=linux/amd64",
        "--only",
        "CFG",
        "BIN-01-neutral",
      ],
      {},
    )
    expect(options.help).toBe(false)
    expect(options.noBuild).toBe(true)
    expect(options.native).toBe(true)
    expect(options.artifacts).toBe("/tmp/artifacts")
    expect(options.platform).toBe("linux/amd64")
    expect(options.selectors).toEqual(["CFG", "BIN-01-neutral"])
  })

  it("treats arguments after -- as selectors", () => {
    const options = parseArgs(["--", "BIN-01-neutral", "CFG-"], {})
    expect(options.selectors).toEqual(["BIN-01-neutral", "CFG-"])
  })

  it("supports environment aliases when flags and selectors are absent", () => {
    const options = parseArgs([], {
      KILO_MANAGED_POLICY_E2E_ONLY: "BIN-01-neutral,CFG-01-byok",
      KILO_MANAGED_POLICY_E2E_OUTPUT: "/tmp/env-artifacts",
      KILO_MANAGED_POLICY_E2E_SKIP_BUILD: "1",
      KILO_MANAGED_POLICY_E2E_ALLOW_BLOCKED: "1",
    })
    expect(options.selectors).toEqual(["BIN-01-neutral", "CFG-01-byok"])
    expect(options.artifacts).toBe("/tmp/env-artifacts")
    expect(options.noBuild).toBe(true)
    expect(options.allowBlocked).toBe(true)
  })

  it("prefers CLI selectors and --artifacts over environment aliases", () => {
    const options = parseArgs(["--artifacts", "/tmp/cli-artifacts", "CFG-01-byok"], {
      KILO_MANAGED_POLICY_E2E_ONLY: "BIN-01-neutral",
      KILO_MANAGED_POLICY_E2E_OUTPUT: "/tmp/env-artifacts",
    })
    expect(options.selectors).toEqual(["CFG-01-byok"])
    expect(options.artifacts).toBe("/tmp/cli-artifacts")
  })

  it("resolves the default and explicit artifact roots", () => {
    expect(artifactsRoot(parseArgs([], {}), "/tmp/base")).toBe("/tmp/base/kilo-managed-policy-e2e")
    expect(artifactsRoot(parseArgs(["--artifacts", "relative-artifacts"], {}), "/tmp/base")).toBe(
      `${process.cwd()}/relative-artifacts`,
    )
  })

  it("rejects unknown flags, missing values, and malformed selectors", () => {
    expect(() => parseArgs(["--bogus"], {})).toThrow(UsageError)
    expect(() => parseArgs(["--artifacts"], {})).toThrow("--artifacts requires a value")
    expect(() => parseArgs(["--platform", "--list"], {})).toThrow("--platform requires a value")
    expect(() => parseArgs(["--only", "BIN-01-neutral,,CFG"], {})).toThrow("empty token")
    expect(() => parseArgs([], { KILO_MANAGED_POLICY_E2E_ONLY: "nope" })).not.toThrow()
  })

  it("parses package, execute, and registered session options", () => {
    const pkg = parseArgs(["--package", "/tmp/pkg", "--platform=linux/amd64"], {})
    expect(pkg.packageDir).toBe("/tmp/pkg")
    expect(pkg.platform).toBe("linux/amd64")

    const run = parseArgs(["--execute=/tmp/pkg", "--artifacts", "/tmp/out", "--session", "workbench-input"], {})
    expect(run.executeDir).toBe("/tmp/pkg")
    expect(run.artifacts).toBe("/tmp/out")
    expect(run.session).toBe("workbench-input")

    expect(parseArgs(["--execute", "/tmp/pkg", "BIN-01-neutral"], {}).selectors).toEqual(["BIN-01-neutral"])
  })

  it("rejects conflicting package, execute, session, and list flag combinations", () => {
    expect(() => parseArgs(["--package", "/tmp/pkg", "--execute", "/tmp/pkg"], {})).toThrow("cannot be combined")
    expect(() => parseArgs(["--package", "/tmp/pkg", "--native"], {})).toThrow("--native")
    expect(() => parseArgs(["--package", "/tmp/pkg", "--no-build"], {})).toThrow("--no-build")
    expect(() => parseArgs(["--package", "/tmp/pkg", "--session", "workbench-input"], {})).toThrow("--session")
    expect(() => parseArgs(["--package", "/tmp/pkg", "BIN-01-neutral"], {})).toThrow(
      "does not accept scenario selectors",
    )
    expect(() => parseArgs(["--package", "/tmp/pkg", "--list"], {})).toThrow("--list")
    expect(() => parseArgs(["--execute", "/tmp/pkg", "--native"], {})).toThrow("--native")
    expect(() => parseArgs(["--execute", "/tmp/pkg", "--list"], {})).toThrow("--list")
    expect(() => parseArgs(["--session", "workbench-input", "BIN-01-neutral"], {})).toThrow("cannot be combined")
    expect(() => parseArgs(["--session", "workbench-input", "--native"], {})).toThrow("Docker runner")
    expect(() => parseArgs(["--session", "unknown"], {})).toThrow("Unknown session interaction")
    for (const id of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      expect(() => parseArgs(["--session", id], {})).toThrow("Unknown session interaction")
    }
  })

  it("documents flags, environment aliases, and exit codes in help output", () => {
    const text = helpText()
    for (const token of [
      "--list",
      "--only",
      "--no-build",
      "--artifacts",
      "--platform",
      "--package",
      "--execute",
      "--session",
      "workbench-input",
      "--native",
      "--help",
      "KILO_MANAGED_POLICY_E2E_ONLY",
      "KILO_MANAGED_POLICY_E2E_OUTPUT",
      "KILO_MANAGED_POLICY_E2E_SKIP_BUILD",
      "KILO_MANAGED_POLICY_E2E_ALLOW_BLOCKED",
      "130",
    ]) {
      expect(text).toContain(token)
    }
  })
})

describe("VS Code managed-policy selector and list parsing", () => {
  it("lists all VS Code catalog entries with shared groups", () => {
    const rows = listScenarios()
    expect(rows).toHaveLength(106)
    expect(rows.map((row) => row.id)).toContain("BIN-01-neutral")
    expect(rows.map((row) => row.id)).toContain("CFG-01-byok")
    expect(formatList(listScenarios(["BIN-01-neutral"]))).toBe(
      "BIN-01-neutral\tBIN\tManaged policy with no restrictions; read succeeds",
    )
  })

  it("filters lists by groups and prefixes", () => {
    expect(listScenarios(["CFG-01-"]).map((row) => row.id)).toEqual(["CFG-01-byok"])
    expect(listScenarios(["RELOAD"]).map((row) => row.group)).toEqual(["RELOAD", "RELOAD", "RELOAD", "RELOAD"])
    expect(listScenarios(["BIN-01-neutral", "CFG-01-byok"])).toHaveLength(2)
  })

  it("throws a usage error for unknown selectors", () => {
    expect(() => listScenarios(["not-a-scenario"])).toThrow(UsageError)
    expect(() => resolveSelection(["BIN-04"])).toThrow("Unknown scenario selector")
  })

  it("resolves UI, chat, and reload selections consistently", () => {
    const all = resolveSelection([])
    expect(all.ui).toHaveLength(18)
    expect(all.chat.length + all.reload.size + all.ui.length).toBe(106)

    const targeted = resolveSelection(["BIN-01-neutral", "CFG-01-byok"])
    expect(targeted.tokens).toEqual(["BIN-01-neutral", "CFG-01-byok"])
    expect(targeted.ui.map((scenario) => scenario.id)).toEqual(["CFG-01-byok"])
    expect([...targeted.chatIds]).toEqual(["BIN-01-neutral"])
    expect(targeted.reload.size).toBe(0)
  })
})
