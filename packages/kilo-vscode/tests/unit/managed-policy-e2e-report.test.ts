import { describe, expect, it } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DockerError } from "@kilocode/kilo-e2e/docker"
import { ReportError } from "@kilocode/kilo-e2e/managed-policy/report"
import { SetupError, UsageError } from "../../tests/managed-policy-e2e/errors"
import {
  assertReportMatchesRun,
  buildReport,
  containerExitCode,
  errorExitCode,
  exitCode,
  legacyResults,
  mergeCleanup,
  summaryLines,
  summaryObject,
  withCleanup,
  writeReports,
  type CaseResult,
} from "../../tests/managed-policy-e2e/report"

const commit = "a".repeat(40)
const cliDigest = "1".repeat(64)
const vsixDigest = "2".repeat(64)

function result(overrides: Partial<CaseResult> & Pick<CaseResult, "id" | "result">): CaseResult {
  return {
    title: `Title ${overrides.id}`,
    group: "CFG",
    attribution: "org",
    expected: "expected",
    screenshots: [],
    ...overrides,
  }
}

function sample(results: CaseResult[]) {
  return buildReport({
    commit,
    platform: "linux-arm64",
    versions: { vscode: "1.151.1", cli: "7.11.2", bun: "1.4.4" },
    digests: { vsix: vsixDigest, cli: cliDigest },
    selector: ["BIN-01-neutral", "CFG-01-byok"],
    results,
    directory: "/tmp/artifacts",
    report: "/tmp/artifacts/report.json",
    logs: ["/tmp/artifacts/CFG-01-byok.log"],
    vsix: "/tmp/artifacts/kilo-code-managed-policy.vsix",
    cleanup: { status: "clean" },
  })
}

describe("VS Code normalized report mapping", () => {
  it("builds a normalized report with provenance, selector, counts, and artifacts", () => {
    const report = sample([
      result({ id: "passed", result: "passed", observed: "observed text", screenshots: ["/tmp/artifacts/passed.png"] }),
      result({ id: "failed", result: "failed", error: "failed hard", screenshots: ["/tmp/artifacts/failed.png"] }),
      result({ id: "blocked", result: "blocked", observed: "blocked obs" }),
      result({ id: "na", result: "not_applicable", attribution: "Not applicable" }),
      result({ id: "interrupted", result: "not_run", observed: "Interrupted before completion" }),
    ])
    expect(report.client).toBe("vscode")
    expect(report.schemaVersion).toBe(1)
    expect(report.commit).toBe(commit)
    expect(report.platform).toBe("linux-arm64")
    expect(report.selector).toEqual(["BIN-01-neutral", "CFG-01-byok"])
    expect(report.provenance).toEqual({
      versions: { vscode: "1.151.1", cli: "7.11.2", bun: "1.4.4" },
      digests: { vsix: vsixDigest, cli: cliDigest },
    })
    expect(report.counts).toEqual({
      total: 5,
      passed: 1,
      failed: 1,
      blocked: 1,
      unavailable: 0,
      not_applicable: 1,
      not_run: 1,
    })
    expect(report.artifacts.directory).toBe("/tmp/artifacts")
    expect(report.artifacts.report).toBe("/tmp/artifacts/report.json")
    expect(report.artifacts.vsix).toBe("/tmp/artifacts/kilo-code-managed-policy.vsix")
    expect(report.artifacts.logs).toEqual(["/tmp/artifacts/CFG-01-byok.log"])
    expect(new Set(report.artifacts.screenshots)).toEqual(
      new Set(["/tmp/artifacts/passed.png", "/tmp/artifacts/failed.png"]),
    )
    expect(report.cleanup).toEqual({ status: "clean" })
    expect(report.cases.map((row) => [row.id, row.status, row.detail])).toEqual([
      ["passed", "passed", "observed text"],
      ["failed", "failed", "failed hard"],
      ["blocked", "blocked", "blocked obs"],
      ["na", "not_applicable", ""],
      ["interrupted", "not_run", "Interrupted before completion"],
    ])
    expect(report.cases[0]?.title).toBe("Title passed")
  })

  it("includes setup failure screenshots in report artifacts", () => {
    const report = buildReport({
      commit,
      platform: "linux-arm64",
      versions: { vscode: "1.151.1", cli: "7.11.2", bun: "1.4.4" },
      digests: { vsix: vsixDigest, cli: cliDigest },
      selector: ["BIN-01-neutral"],
      results: [result({ id: "BIN-01-neutral", result: "failed", error: "setup failed" })],
      directory: "/tmp/artifacts",
      report: "/tmp/artifacts/report.json",
      logs: ["/tmp/artifacts/chat-matrix.log"],
      screenshots: ["/tmp/artifacts/chat-default-setup-failed.png"],
      vsix: "/tmp/artifacts/kilo-code-managed-policy.vsix",
      cleanup: { status: "clean" },
    })
    expect(report.artifacts.screenshots).toEqual(["/tmp/artifacts/chat-default-setup-failed.png"])
  })

  it("writes normalized report.json and regenerates legacy results.json", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kilo-report-test-"))
    try {
      const report = sample([result({ id: "a", result: "passed", observed: "ok" })])
      const paths = await writeReports({ directory: dir, report })
      expect(existsSync(paths.report)).toBe(true)
      expect(existsSync(paths.results)).toBe(true)
      const legacy = JSON.parse(readFileSync(paths.results, "utf8"))
      expect(legacy.revision).toBe(commit)
      expect(legacy.results).toHaveLength(1)
      expect(legacy.results[0]).toMatchObject({ id: "a", result: "passed", observed: "ok" })
      expect(JSON.parse(readFileSync(paths.report, "utf8")).client).toBe("vscode")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("rejects malformed digests through the shared report validation", () => {
    expect(() =>
      buildReport({
        commit,
        platform: "linux-arm64",
        versions: { vscode: "1.151.1" },
        digests: { vsix: "not-a-digest", cli: cliDigest },
        selector: [],
        results: [result({ id: "x", result: "passed" })],
        directory: "/tmp/out",
        report: "/tmp/out/report.json",
        vsix: "/tmp/out/kilo.vsix",
      }),
    ).toThrow(ReportError)
  })
})

describe("VS Code legacy results compatibility", () => {
  it("maps normalized cases to the legacy results schema", () => {
    const report = sample([
      result({
        id: "BIN-01-neutral",
        title: "Managed policy",
        group: "BIN",
        result: "passed",
        observed: "ok",
        screenshots: ["/tmp/artifacts/bin.png"],
        mcpCalls: 0,
      }),
      result({ id: "CFG-01-byok", result: "failed", error: "boom", screenshots: [] }),
      result({ id: "CFG-blocked", result: "blocked", observed: "blocked detail" }),
      result({ id: "RL-01", result: "not_run", observed: "Interrupted before completion" }),
    ])
    const legacy = legacyResults(report)
    expect(legacy.revision).toBe(commit)
    expect(legacy.platform).toBe("linux-arm64")
    expect(legacy.vscode).toBe("1.151.1")
    expect(legacy.vsix).toBe("/tmp/artifacts/kilo-code-managed-policy.vsix")
    expect(legacy.vsixSha256).toBe(vsixDigest)
    expect(legacy.bundledCliSha256).toBe(cliDigest)
    expect(legacy.results.map((row) => [row.id, row.result])).toEqual([
      ["BIN-01-neutral", "passed"],
      ["CFG-01-byok", "failed"],
      ["CFG-blocked", "blocked"],
      ["RL-01", "blocked"],
    ])
    const passed = legacy.results[0]!
    expect(passed.title).toBe("Managed policy")
    expect(passed.group).toBe("BIN")
    expect(passed.observed).toBe("ok")
    expect(passed.mcpCalls).toBe(0)
    expect(legacy.results[1]!.error).toBe("boom")
    expect(legacy.results[2]!.error).toBe("blocked detail")
    expect(legacy.results[3]!.error).toBe("Interrupted before completion")
  })
})

describe("VS Code runner exit codes and cleanup", () => {
  it("maps report outcomes to shared exit codes", () => {
    const passed = sample([result({ id: "a", result: "passed" }), result({ id: "b", result: "not_applicable" })])
    expect(exitCode(passed)).toBe(0)

    const blocked = sample([result({ id: "a", result: "passed" }), result({ id: "b", result: "blocked" })])
    expect(exitCode(blocked)).toBe(1)
    expect(exitCode(blocked, { allowBlocked: true })).toBe(0)

    const failed = sample([result({ id: "a", result: "failed" })])
    expect(exitCode(failed)).toBe(1)
    expect(exitCode(failed, { allowBlocked: true })).toBe(1)

    const notRun = sample([result({ id: "a", result: "not_run" })])
    expect(exitCode(notRun)).toBe(1)
    expect(exitCode(passed, { interrupted: true })).toBe(130)
    expect(exitCode(passed, { cleanup: { status: "failed" } })).toBe(1)
    expect(exitCode(sample([]))).toBe(1)
  })

  it("merges driver and container cleanup outcomes without losing failures", () => {
    expect(mergeCleanup({ status: "clean" }, { status: "clean" })).toEqual({ status: "clean" })
    expect(mergeCleanup({ status: "failed", detail: "editor" }, { status: "clean" })).toEqual({
      status: "failed",
      detail: "editor",
    })
    expect(mergeCleanup({ status: "clean" }, { status: "failed", detail: "docker rm" })).toEqual({
      status: "failed",
      detail: "docker rm",
    })
    expect(mergeCleanup({ status: "failed", detail: "editor" }, { status: "failed", detail: "docker rm" })).toEqual({
      status: "failed",
      detail: "editor; docker rm",
    })
    expect(mergeCleanup({ status: "skipped", detail: "retained" }, { status: "clean" })).toEqual({
      status: "skipped",
      detail: "retained",
    })
    expect(mergeCleanup({ status: "skipped" }, { status: "skipped", detail: "host detail" })).toEqual({
      status: "skipped",
      detail: "host detail",
    })
    expect(mergeCleanup({ status: "skipped", detail: "first" }, { status: "skipped", detail: "second" })).toEqual({
      status: "skipped",
      detail: "first; second",
    })
    expect(mergeCleanup({ status: "skipped", detail: "same" }, { status: "skipped", detail: "same" })).toEqual({
      status: "skipped",
      detail: "same",
    })
  })

  it("applies cleanup updates through validation", () => {
    const report = sample([result({ id: "a", result: "passed" })])
    const updated = withCleanup(report, { status: "failed", detail: "VS Code did not exit" })
    expect(updated.cleanup).toEqual({ status: "failed", detail: "VS Code did not exit" })
    expect(report.cleanup).toEqual({ status: "clean" })
  })

  it("validates that a container report matches the current run provenance", () => {
    const report = sample([result({ id: "a", result: "passed" })])
    const expected = { commit, selector: ["BIN-01-neutral", "CFG-01-byok"], cliSha: cliDigest, vsixSha: vsixDigest }
    expect(() => assertReportMatchesRun(report, expected)).not.toThrow()
    expect(() => assertReportMatchesRun(report, { ...expected, commit: "b".repeat(40) })).toThrow(SetupError)
    expect(() => assertReportMatchesRun(report, { ...expected, cliSha: "9".repeat(64) })).toThrow("CLI digest")
    expect(() => assertReportMatchesRun(report, { ...expected, vsixSha: "9".repeat(64) })).toThrow("VSIX digest")
    expect(() => assertReportMatchesRun(report, { ...expected, selector: ["BIN-01-neutral"] })).toThrow("selector")
  })

  it("binds driver, image, and session provenance and rejects mismatches", () => {
    const driverDigest = "3".repeat(64)
    const imageDigest = "4".repeat(64)
    const report = buildReport({
      commit,
      platform: "linux-arm64",
      versions: { vscode: "1.151.1", cli: "7.11.2", bun: "1.4.4" },
      digests: { vsix: vsixDigest, cli: cliDigest, driver: driverDigest, image: imageDigest },
      selector: [],
      results: [result({ id: "workbench-input", result: "passed", group: "SESSION" })],
      directory: "/tmp/artifacts",
      report: "/tmp/artifacts/report.json",
      vsix: "/tmp/inputs/kilo-code-managed-policy.vsix",
      cleanup: { status: "clean" },
      session: "workbench-input",
    })
    expect(report["session"]).toBe("workbench-input")
    expect(report.provenance.digests.driver).toBe(driverDigest)
    expect(report.provenance.digests.image).toBe(imageDigest)
    const expected = {
      commit,
      selector: [],
      cliSha: cliDigest,
      vsixSha: vsixDigest,
      driverSha: driverDigest,
      imageSha: imageDigest,
      session: "workbench-input",
    }
    expect(() => assertReportMatchesRun(report, expected)).not.toThrow()
    expect(() => assertReportMatchesRun(report, { ...expected, driverSha: "9".repeat(64) })).toThrow("driver digest")
    expect(() => assertReportMatchesRun(report, { ...expected, imageSha: "9".repeat(64) })).toThrow("image digest")
    expect(() => assertReportMatchesRun(report, { ...expected, session: "other" })).toThrow("session")
    expect(() => assertReportMatchesRun(report, { ...expected, session: undefined })).toThrow("session")
    const paths = { report: "/tmp/artifacts/report.json", results: "/tmp/artifacts/results.json" }
    expect(summaryObject(report, paths)).toMatchObject({ session: "workbench-input" })
    expect(summaryLines(report, paths).join("\n")).toContain(`driver=${driverDigest}`)
  })

  it("maps container exit codes without letting a stale report hide failures", () => {
    const passed = sample([result({ id: "a", result: "passed" })])
    const failed = sample([result({ id: "a", result: "failed" })])
    expect(containerExitCode({ containerCode: 0, interrupted: false })).toBe(1)
    expect(containerExitCode({ containerCode: 2, interrupted: false })).toBe(2)
    expect(containerExitCode({ containerCode: 137, interrupted: false })).toBe(1)
    expect(containerExitCode({ report: passed, containerCode: 0, interrupted: false })).toBe(0)
    expect(containerExitCode({ report: passed, containerCode: 1, interrupted: false })).toBe(1)
    expect(containerExitCode({ report: passed, containerCode: 2, interrupted: false })).toBe(2)
    expect(containerExitCode({ report: passed, containerCode: 137, interrupted: false })).toBe(1)
    expect(containerExitCode({ report: failed, containerCode: 0, interrupted: false })).toBe(1)
    expect(containerExitCode({ report: failed, containerCode: 1, interrupted: false })).toBe(1)
    expect(containerExitCode({ report: failed, containerCode: 2, interrupted: false })).toBe(2)
    expect(containerExitCode({ report: passed, containerCode: 3, interrupted: false })).toBe(3)
    const notRun = sample([result({ id: "a", result: "not_run" })])
    expect(containerExitCode({ report: notRun, containerCode: 130, interrupted: false })).toBe(130)
    expect(containerExitCode({ report: passed, containerCode: 0, interrupted: true })).toBe(130)
    expect(containerExitCode({ containerCode: 130, interrupted: true })).toBe(130)
  })

  it("maps runner and Docker errors to shared exit codes", () => {
    expect(errorExitCode(new DockerError("unavailable", "no docker"))).toBe(1)
    expect(errorExitCode(new DockerError("build", "bad image"))).toBe(2)
    expect(errorExitCode(new DockerError("plan", "bad plan"))).toBe(2)
    expect(errorExitCode(new DockerError("run", "bad run"))).toBe(2)
    expect(errorExitCode(new UsageError("bad selector"))).toBe(2)
    expect(errorExitCode(new SetupError("missing vsix"))).toBe(2)
    expect(errorExitCode(new Error("unexpected"))).toBe(2)
  })

  it("summarizes selector, artifacts, versions, digests, and legacy fields", () => {
    const report = sample([result({ id: "a", result: "passed" })])
    const paths = { report: "/tmp/artifacts/report.json", results: "/tmp/artifacts/results.json" }
    const lines = summaryLines(report, paths).join("\n")
    expect(lines).toContain("selector: BIN-01-neutral, CFG-01-byok")
    expect(lines).toContain("artifacts: /tmp/artifacts")
    expect(lines).toContain("report: /tmp/artifacts/report.json")
    expect(lines).toContain("results: /tmp/artifacts/results.json")
    expect(lines).toContain("vscode=1.151.1")
    expect(lines).toContain(`vsix=${vsixDigest}`)
    expect(lines).toContain("cleanup: clean")
    expect(summaryObject(report, paths)).toMatchObject({
      client: "vscode",
      selector: ["BIN-01-neutral", "CFG-01-byok"],
      artifacts: "/tmp/artifacts",
      report: "/tmp/artifacts/report.json",
      results: "/tmp/artifacts/results.json",
      passed: 1,
      failed: 0,
      blocked: 0,
      notApplicable: 0,
      total: 1,
    })
  })
})
