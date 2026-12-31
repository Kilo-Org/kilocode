import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  MANAGED_POLICY_EXIT_CODES,
  managedPolicyExitCode,
  readManagedPolicyReport,
  validateManagedPolicyReport,
  writeManagedPolicyReport,
} from "@kilocode/kilo-e2e/managed-policy/report"
import { finalExitCode } from "../script/managed-policy/run"
import {
  createTuiReport,
  fallbackTuiCases,
  finalizeTuiReport,
  scanTuiArtifacts,
  TuiEvidenceError,
  validateTuiEvidence,
  type TuiCaseResult,
  type TuiReportInput,
  type TuiRun,
} from "../script/managed-policy/report"

const COMMIT = "1".repeat(40)
const SHA = "a".repeat(64)

function run(overrides: Partial<TuiRun> = {}): TuiRun {
  return {
    mode: "bash",
    selectors: ["BIN-01-neutral", "CFG-01-byok"],
    startedAt: "2026-12-23T04:00:00.000Z",
    finishedAt: "2026-12-23T04:01:00.000Z",
    binaryVersion: "kilo2 0.0.0-dev",
    binarySha256: SHA,
    target: "linux-arm64",
    platform: "linux/arm64",
    bun: "1.4.4",
    image: "kilo-tui-policy-lab:local",
    display: "1440x900x24 Xvfb",
    terminal: "xterm DejaVu Sans Mono 11 fullscreen",
    tmux: "159x46 PTY",
    driverScript: "/artifacts/driver/container.js",
    ...overrides,
  }
}

function cases(): TuiCaseResult[] {
  return [
    {
      id: "BIN-01-neutral",
      title: "Neutral baseline",
      group: "BIN",
      result: "passed",
      attribution: "none",
      expected: "Done",
      screenshots: ["screenshots/bin-01.png"],
      observed: "finished",
      mcpCalls: 0,
    },
    {
      id: "CFG-01-byok",
      title: "BYOK restriction",
      group: "CFG",
      result: "failed",
      attribution: "org",
      expected: "restricted",
      screenshots: ["screenshots/cfg-01.png"],
      observed: "bad output",
      error: "Expected restriction",
      missingTools: ["fixture"],
      toolResults: ["tool-result"],
      policyFetches: [1, 2],
    },
    {
      id: "SH-07-shell-rule-order-allow-then-deny",
      title: "No TUI surface",
      group: "SHELL",
      result: "not_applicable",
      attribution: "n/a",
      screenshots: [],
    },
  ]
}

function input(overrides: Partial<TuiReportInput> = {}): TuiReportInput {
  return {
    run: run(),
    cases: cases(),
    selector: ["BIN-01-neutral", "CFG-01-byok"],
    commit: COMMIT,
    artifactsDir: "/tmp/policy-demo",
    logs: ["logs/launch-x.txt"],
    ...overrides,
  }
}

function materialize(dir: string, paths: readonly string[], content = "artifact") {
  for (const path of paths) {
    const file = join(dir, path)
    mkdirSync(join(file, ".."), { recursive: true })
    writeFileSync(file, content)
  }
}

describe("CLI/TUI managed-policy normalized report", () => {
  test("maps run/case fields into a validated normalized report", () => {
    const report = createTuiReport(input())
    const validated = validateManagedPolicyReport(report)
    expect(validated.schemaVersion).toBe(1)
    expect(validated.client).toBe("cli")
    expect(validated.commit).toBe(COMMIT)
    expect(validated.platform).toBe("linux-arm64")
    expect(validated.provenance).toEqual({
      versions: { cli: "kilo2 0.0.0-dev", bun: "1.4.4" },
      digests: { cli: SHA },
    })
    expect(validated.selector).toEqual(["BIN-01-neutral", "CFG-01-byok"])
    expect(validated.counts).toEqual({
      total: 3,
      passed: 1,
      failed: 1,
      blocked: 0,
      unavailable: 0,
      not_applicable: 1,
      not_run: 0,
    })
    expect(validated.artifacts.screenshots).toEqual(["screenshots/bin-01.png", "screenshots/cfg-01.png"])
    expect(validated.artifacts.logs).toEqual(["logs/launch-x.txt"])
    expect(report).toMatchObject({ run: run() })
    expect(report.cases.at(1)).toMatchObject({
      id: "CFG-01-byok",
      status: "failed",
      detail: "Expected restriction",
      observed: "bad output",
      missingTools: ["fixture"],
      toolResults: ["tool-result"],
      policyFetches: [1, 2],
    })
    expect(report.cases.at(0)).toMatchObject({ status: "passed", detail: "finished", mcpCalls: 0 })
    expect(report.cases.at(2)).toMatchObject({ status: "not_applicable", detail: "" })
  })

  test("accepts a missing commit and rejects non-SHA provenance digests", () => {
    const report = createTuiReport(input({ commit: null }))
    expect(report.commit).toBeNull()
    expect(() => createTuiReport(input({ run: run({ binarySha256: "not-a-digest" }) }))).toThrow()
  })

  test("rejects missing artifacts, missing evidence, and incomplete run metadata", () => {
    const dir = mkdtempSync(join(tmpdir(), "kilo-tui-evidence-"))
    try {
      const report = createTuiReport(input({ artifactsDir: dir }))
      expect(() => validateTuiEvidence(report, dir)).toThrow(TuiEvidenceError)
      materialize(dir, ["screenshots/bin-01.png", "screenshots/cfg-01.png", "logs/launch-x.txt"])
      expect(() => validateTuiEvidence(report, dir)).not.toThrow()

      rmSync(join(dir, "screenshots/bin-01.png"))
      expect(() => validateTuiEvidence(report, dir)).toThrow("Missing artifact referenced by report")

      materialize(dir, ["screenshots/bin-01.png"], "")
      expect(() => validateTuiEvidence(report, dir)).toThrow("Empty artifact referenced by report")
      materialize(dir, ["screenshots/bin-01.png"])

      const noShot = createTuiReport(
        input({
          artifactsDir: dir,
          cases: [{ ...cases()[0], screenshots: [] }],
          logs: [],
        }),
      )
      expect(() => validateTuiEvidence(noShot, dir)).toThrow("has no native screenshot")

      const noObserved = createTuiReport(
        input({
          artifactsDir: dir,
          cases: [{ ...cases()[0], observed: "" }],
        }),
      )
      expect(() => validateTuiEvidence(noObserved, dir)).toThrow("has no observed evidence")

      const unknownVersion = createTuiReport(input({ artifactsDir: dir, run: run({ binaryVersion: "unknown" }) }))
      expect(() => validateTuiEvidence(unknownVersion, dir)).toThrow("binaryVersion")
      const unknownImage = createTuiReport(input({ artifactsDir: dir, run: run({ image: "" }) }))
      expect(() => validateTuiEvidence(unknownImage, dir)).toThrow("image")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("round-trips normalized and legacy fields through report.json", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kilo-tui-report-"))
    try {
      materialize(dir, ["screenshots/bin-01.png", "screenshots/cfg-01.png", "logs/launch-x.txt"])
      const file = join(dir, "report.json")
      await writeManagedPolicyReport(file, createTuiReport(input({ artifactsDir: dir })))
      const loaded = await readManagedPolicyReport(file)
      expect(loaded).toMatchObject({ run: run() })
      expect(loaded.cases.map((row) => row.status)).toEqual(["passed", "failed", "not_applicable"])
      expect(loaded.cleanup.status).toBe("skipped")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("finalizes cleanup on container reports and writes fallback reports when missing or invalid", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kilo-tui-report-"))
    try {
      const file = join(dir, "report.json")
      materialize(dir, [
        "logs/launch-early.txt",
        "logs/launch-x.txt",
        "screenshots/BIN-01-neutral-failed.png",
        "screenshots/bin-01.png",
        "screenshots/cfg-01.png",
        "screenshots/orphan.png",
      ])
      const scanned = scanTuiArtifacts(dir)
      expect(scanned.logs).toEqual(["logs/launch-early.txt", "logs/launch-x.txt"])
      expect(scanned.screenshots).toContain("screenshots/orphan.png")
      expect(scanTuiArtifacts(join(dir, "missing"))).toEqual({ logs: [], screenshots: [] })
      const fallbackInput = input({
        artifactsDir: dir,
        cases: fallbackTuiCases(
          [
            { id: "BIN-01-neutral", title: "Neutral baseline", group: "BIN" },
            { id: "CFG-01-byok", title: "BYOK restriction", group: "CFG" },
          ],
          "Run interrupted before this scenario completed",
          scanned.screenshots,
        ),
        selector: ["BIN-01-neutral", "CFG-01-byok"],
        logs: scanned.logs,
        screenshots: scanned.screenshots,
        digests: {
          cli: SHA,
          driver: "b".repeat(64),
          mcpFixture: "d".repeat(64),
        },
      })

      const missing = await finalizeTuiReport(file, fallbackInput, { status: "clean" })
      expect(missing.source).toBe("fallback")
      expect(missing.report.cases.map((row) => row.status)).toEqual(["not_run", "not_run"])
      expect(missing.report.counts.not_run).toBe(2)
      expect(missing.report.cleanup).toEqual({ status: "clean" })
      expect(managedPolicyExitCode(missing.report)).toBe(MANAGED_POLICY_EXIT_CODES.failed)
      expect(missing.report.cases.at(0)).toMatchObject({
        observed: "Run interrupted before this scenario completed",
        screenshots: ["screenshots/BIN-01-neutral-failed.png"],
      })

      await writeManagedPolicyReport(file, createTuiReport(input({ artifactsDir: dir })))
      const kept = await finalizeTuiReport(file, fallbackInput, { status: "clean" })
      expect(kept.source).toBe("container")
      expect(kept.report.cleanup).toEqual({ status: "clean" })
      expect(kept.report).toMatchObject({ run: run() })
      expect(kept.report.provenance.digests).toEqual({
        cli: SHA,
        driver: "b".repeat(64),
        mcpFixture: "d".repeat(64),
      })

      rmSync(join(dir, "screenshots/bin-01.png"))
      const missingEvidence = await finalizeTuiReport(file, fallbackInput, { status: "clean" })
      expect(missingEvidence.source).toBe("fallback")
      expect(missingEvidence.report.cases.every((row) => row.status === "not_run")).toBe(true)
      expect(managedPolicyExitCode(missingEvidence.report)).toBe(MANAGED_POLICY_EXIT_CODES.failed)

      const failedCleanup = await finalizeTuiReport(file, fallbackInput, {
        status: "failed",
        detail: "docker rm failed",
      })
      expect(failedCleanup.source).toBe("fallback")
      expect(finalExitCode(failedCleanup.report, { code: 0, interrupted: false })).toBe(
        MANAGED_POLICY_EXIT_CODES.failed,
      )

      await Bun.write(file, "{ not valid json")
      const repaired = await finalizeTuiReport(file, fallbackInput, { status: "clean" })
      expect(repaired.source).toBe("fallback")
      const loaded = await readManagedPolicyReport(file)
      expect(loaded.cases.every((row) => row.status === "not_run")).toBe(true)
      expect(loaded.cleanup).toEqual({ status: "clean" })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("maps report statuses, cleanup failures, container failures, and interrupts to shared exit codes", () => {
    const make = (result: TuiCaseResult["result"], index: number): TuiCaseResult => ({
      id: `CASE-${index}-${result}`,
      title: result,
      group: "BIN",
      result,
      attribution: "n/a",
      screenshots: [],
    })
    const report = (...statuses: TuiCaseResult["result"][]) => createTuiReport(input({ cases: statuses.map(make) }))
    const passing = report("passed", "not_applicable")
    expect(managedPolicyExitCode(passing)).toBe(MANAGED_POLICY_EXIT_CODES.passed)
    expect(finalExitCode(passing, { code: 0, interrupted: false })).toBe(0)
    expect(finalExitCode(passing, { code: 1, interrupted: false })).toBe(1)
    expect(finalExitCode(passing, { code: 0, interrupted: true })).toBe(130)
    expect(finalExitCode(passing, { code: 130, interrupted: true })).toBe(130)
    for (const status of ["failed", "blocked", "unavailable", "not_run"] as const) {
      const failing = report("passed", status)
      expect(managedPolicyExitCode(failing)).toBe(MANAGED_POLICY_EXIT_CODES.failed)
      expect(finalExitCode(failing, { code: 0, interrupted: false })).toBe(1)
    }
  })
})
