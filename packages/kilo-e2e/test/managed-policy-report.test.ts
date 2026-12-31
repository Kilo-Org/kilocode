import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  countManagedPolicyCases,
  createManagedPolicyReport,
  MANAGED_POLICY_EXIT_CODES,
  managedPolicyExitCode,
  normalizeVscodeResults,
  readManagedPolicyReport,
  ReportError,
  toVscodeResults,
  validateManagedPolicyReport,
  writeManagedPolicyReport,
  type ManagedPolicyCase,
  type ManagedPolicyCaseStatus,
  type ManagedPolicyReport,
  type ManagedPolicyReportInput,
  type ReportErrorCode,
  type VscodeResults,
} from "../src/managed-policy/report"

const COMMIT = "1".repeat(40)
const SHA = "a".repeat(64)

function cases(...statuses: ManagedPolicyCaseStatus[]): ManagedPolicyCase[] {
  return statuses.map((status, index) => ({
    id: `CASE-${index + 1}`,
    status,
    detail: status,
    screenshots: status === "passed" ? [`screenshots/case-${index + 1}.png`] : [],
  }))
}

function input(overrides: Partial<ManagedPolicyReportInput> = {}): ManagedPolicyReportInput {
  return {
    client: "cli",
    commit: COMMIT,
    platform: "linux-arm64",
    versions: { cli: "7.11.2", bun: "1.4.4" },
    digests: { cli: SHA },
    selector: ["CASE-1"],
    cases: cases("passed", "not_applicable"),
    artifacts: { directory: "/tmp/policy-run" },
    cleanup: { status: "clean" },
    ...overrides,
  }
}

function reportError(value: unknown): ReportError {
  try {
    validateManagedPolicyReport(value)
  } catch (error) {
    if (error instanceof ReportError) return error
    throw error
  }
  throw new Error("expected report validation to fail")
}

function errorCode(value: unknown): ReportErrorCode {
  return reportError(value).code
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error("expected the promise to reject")
}

function sampleReport(): ManagedPolicyReport {
  return createManagedPolicyReport(input())
}

const LEGACY: VscodeResults = {
  revision: COMMIT,
  platform: "darwin-arm64",
  vscode: "1.105.1",
  vsix: "/tmp/output/kilo-code-managed-policy.vsix",
  vsixSha256: "2".repeat(64),
  bundledCliSha256: "3".repeat(64),
  results: [
    {
      id: "BIN-01-neutral",
      title: "Neutral baseline",
      group: "BIN",
      result: "passed",
      attribution: "none",
      expected: "Done",
      screenshots: ["a.png"],
      observed: "ok",
      mcpCalls: 0,
    },
    {
      id: "TOOL-01-read-deny",
      title: "Read deny",
      group: "TOOL",
      result: "failed",
      attribution: "org",
      expected: "blocked",
      screenshots: ["b.png"],
      observed: "bad",
      error: "Expected blocked",
      missingTools: [],
    },
    {
      id: "CUSTOM-01-tool",
      title: "Missing tool",
      group: "CUSTOM",
      result: "blocked",
      attribution: "org",
      expected: "x",
      screenshots: [],
      error: "Requested tool not available",
    },
    {
      id: "SHELL-01-shell",
      title: "Not applicable",
      group: "SHELL",
      result: "not_applicable",
      attribution: "n/a",
      expected: "y",
      screenshots: [],
    },
  ],
}

describe("managed policy report contract", () => {
  test("creates a normalized report with provenance, counts, artifacts, and cleanup", () => {
    const report = sampleReport()
    expect(report.schemaVersion).toBe(1)
    expect(report.client).toBe("cli")
    expect(report.commit).toBe(COMMIT)
    expect(report.platform).toBe("linux-arm64")
    expect(report.provenance).toEqual({
      versions: { cli: "7.11.2", bun: "1.4.4" },
      digests: { cli: SHA },
    })
    expect(report.selector).toEqual(["CASE-1"])
    expect(report.counts).toEqual({
      total: 2,
      passed: 1,
      failed: 0,
      blocked: 0,
      unavailable: 0,
      not_applicable: 1,
      not_run: 0,
    })
    expect(report.cases[0]).toEqual({
      id: "CASE-1",
      status: "passed",
      detail: "passed",
      screenshots: ["screenshots/case-1.png"],
    })
    expect(report.artifacts).toEqual({
      directory: "/tmp/policy-run",
      report: join("/tmp/policy-run", "report.json"),
      screenshots: ["screenshots/case-1.png"],
      logs: [],
    })
    expect(report.cleanup).toEqual({ status: "clean" })
    expect(validateManagedPolicyReport(report)).toEqual(report)
  })

  test("preserves explicit artifacts and loose legacy fields", () => {
    const report = createManagedPolicyReport(
      input({
        commit: null,
        platform: undefined,
        artifacts: {
          directory: "/tmp/policy-run",
          report: "/tmp/custom-report.json",
          screenshots: ["custom.png"],
          logs: ["logs/run.log"],
          vsix: "/tmp/custom.vsix",
        },
        cleanup: { status: "failed", detail: "container left behind" },
        cases: [{ ...cases("passed")[0], title: "Extra", shots: ["a"] }],
      }),
    )
    expect(report.commit).toBeNull()
    expect("platform" in report).toBe(false)
    expect(report.provenance.digests.cli).toBe(SHA)
    expect(report.artifacts).toEqual({
      directory: "/tmp/policy-run",
      report: "/tmp/custom-report.json",
      screenshots: ["custom.png"],
      logs: ["logs/run.log"],
      vsix: "/tmp/custom.vsix",
    })
    expect(report.cleanup).toEqual({ status: "failed", detail: "container left behind" })
    expect(report.cases[0]?.["title"]).toBe("Extra")
    const extra = validateManagedPolicyReport({ ...report, mode: "packaged-headful-docker" })
    expect(extra["mode"]).toBe("packaged-headful-docker")
  })

  test("rejects invalid normalized reports", () => {
    const report = sampleReport()
    expect(errorCode({ ...report, schemaVersion: 2 })).toBe("invalid")
    expect(errorCode({ ...report, commit: "abc" })).toBe("invalid")
    expect(errorCode({ ...report, commit: "A".repeat(40) })).toBe("invalid")
    expect(errorCode({ ...report, provenance: { ...report.provenance, digests: { cli: "abc" } } })).toBe("invalid")
    expect(errorCode({ ...report, cases: [{ ...report.cases[0], status: "unknown" }] })).toBe("invalid")
    expect(errorCode({ ...report, artifacts: undefined })).toBe("invalid")
    expect(errorCode({ ...report, cleanup: { status: "unknown" } })).toBe("invalid")
    expect(errorCode({ ...report, counts: { ...report.counts, passed: report.counts.passed + 1 } })).toBe("counts")
    expect(errorCode({ ...report, counts: { ...report.counts, total: 99 } })).toBe("counts")
    const duplicate = {
      ...report,
      cases: [report.cases[0], report.cases[0]],
      counts: countManagedPolicyCases([report.cases[0], report.cases[0]]),
    }
    expect(errorCode(duplicate)).toBe("duplicate")
    expect(() => createManagedPolicyReport(input({ cases: [cases("passed")[0], cases("passed")[0]] }))).toThrow(
      ReportError,
    )
  })

  test("rejects secret material in reports", () => {
    const report = sampleReport()
    expect(
      errorCode({
        ...report,
        cases: [{ ...report.cases[0], detail: "Bearer abcdefghijklmnop1234" }],
      }),
    ).toBe("secret")
    expect(
      errorCode({
        ...report,
        cases: [{ ...report.cases[0], detail: "request failed: Authorization: Bearer abcdefghijklmnop1234" }],
      }),
    ).toBe("secret")
    expect(
      errorCode({
        ...report,
        cases: [{ ...report.cases[0], detail: "upload failed with token=ghp_abcdefghijklmnop" }],
      }),
    ).toBe("secret")
    expect(
      errorCode({
        ...report,
        cases: [{ ...report.cases[0], detail: "leaked JWT eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCl9.sig" }],
      }),
    ).toBe("secret")
    expect(
      errorCode({
        ...report,
        cases: [{ ...report.cases[0], "x-api-key": "live-value" }],
      }),
    ).toBe("secret")
    expect(
      errorCode({
        ...report,
        cases: [{ ...report.cases[0], GITHUB_TOKEN: "live-value" }],
      }),
    ).toBe("secret")
    expect(
      errorCode({
        ...report,
        cases: [{ ...report.cases[0], accessToken: "value" }],
      }),
    ).toBe("secret")
    for (const detail of [
      '{"token":"abcdefgh"}',
      'api_key="abcdefgh"',
      "client_secret=abcdefgh",
      "db_password: hunter2long",
      "Authorization: Basic dXNlcjpwYXNzMQ==",
      "Authorization: Basic dXNlcjpwYXNz",
    ]) {
      expect(errorCode({ ...report, cases: [{ ...report.cases[0], detail }] })).toBe("secret")
    }
    for (const detail of [
      "Basic authentication failed",
      "Basic settings",
      "Basic Authentication failed",
      "Basic Settings",
      "Basic Authentication Failed",
      "Basic Settings Loaded",
      "task manager loaded",
    ]) {
      expect(() =>
        createManagedPolicyReport(input({ cases: [{ ...report.cases[0], detail }] })),
      ).not.toThrow()
    }
    expect(errorCode({ ...report, credentials: { apiKey: "value" } })).toBe("secret")
  })

  test("defaults omitted artifact logs to an empty array", () => {
    const report = createManagedPolicyReport(
      input({
        artifacts: { directory: "/tmp/out", logs: undefined },
      }),
    )
    expect(report.artifacts.logs).toEqual([])
  })

  test("writes and reads reports from disk with validation", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kilo-policy-report-"))
    try {
      const file = join(dir, "report.json")
      const report = sampleReport()
      await writeManagedPolicyReport(file, report)
      expect(await readManagedPolicyReport(file)).toEqual(report)
      await Bun.write(join(dir, "bad.json"), JSON.stringify({ ...report, schemaVersion: 9 }))
      expect(await failure(readManagedPolicyReport(join(dir, "bad.json")))).toBeInstanceOf(ReportError)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("maps cases to common exit codes", () => {
    expect(managedPolicyExitCode({ cases: cases("passed", "not_applicable") })).toBe(MANAGED_POLICY_EXIT_CODES.passed)
    for (const status of ["failed", "unavailable", "blocked", "not_run"] as const) {
      expect(managedPolicyExitCode({ cases: cases("passed", status) })).toBe(MANAGED_POLICY_EXIT_CODES.failed)
    }
    expect(managedPolicyExitCode({ cases: cases("blocked") }, { allowBlocked: true })).toBe(0)
    expect(managedPolicyExitCode({ cases: cases("blocked", "failed") }, { allowBlocked: true })).toBe(1)
    expect(managedPolicyExitCode({ counts: sampleReport().counts })).toBe(0)
    expect(managedPolicyExitCode({ cases: [] })).toBe(1)
    expect(managedPolicyExitCode({ cases: [] }, { allowBlocked: true })).toBe(1)
    expect(
      managedPolicyExitCode({
        counts: { total: 0, passed: 0, failed: 0, blocked: 0, unavailable: 0, not_applicable: 0, not_run: 0 },
      }),
    ).toBe(1)
    expect(managedPolicyExitCode({ cases: cases("passed") }, { cleanup: { status: "failed" } })).toBe(1)
    expect(managedPolicyExitCode({ report: sampleReport() })).toBe(0)
    expect(managedPolicyExitCode(sampleReport())).toBe(0)
    expect(managedPolicyExitCode(createManagedPolicyReport(input({ cases: cases("failed") })))).toBe(1)
    expect(
      managedPolicyExitCode({
        ...sampleReport(),
        cleanup: { status: "failed", detail: "container left behind" },
      }),
    ).toBe(1)
    expect(managedPolicyExitCode(createManagedPolicyReport(input({ cases: [] })))).toBe(1)
    expect(managedPolicyExitCode({ cases: cases("passed") }, { usage: true })).toBe(2)
    expect(managedPolicyExitCode({ cases: cases("passed") }, { consentRequired: true })).toBe(3)
    expect(managedPolicyExitCode({ cases: cases("passed") }, { interrupted: true })).toBe(130)
  })
})

describe("VS Code results.json compatibility", () => {
  test("normalizes legacy results and converts them back", () => {
    const report = normalizeVscodeResults(LEGACY, { selector: ["BIN-01-neutral"] })
    expect(report.client).toBe("vscode")
    expect(report.commit).toBe(COMMIT)
    expect(report.platform).toBe("darwin-arm64")
    expect(report.provenance).toEqual({
      versions: { vscode: "1.105.1" },
      digests: { vsix: LEGACY.vsixSha256, cli: LEGACY.bundledCliSha256 },
    })
    expect(report.selector).toEqual(["BIN-01-neutral"])
    expect(report.counts).toEqual({
      total: 4,
      passed: 1,
      failed: 1,
      blocked: 1,
      unavailable: 0,
      not_applicable: 1,
      not_run: 0,
    })
    const dir = dirname(LEGACY.vsix)
    expect(report.artifacts).toEqual({
      directory: dir,
      report: join(dir, "report.json"),
      screenshots: ["a.png", "b.png"],
      logs: [],
      vsix: LEGACY.vsix,
    })
    expect(report.cleanup.status).toBe("skipped")
    expect(report.cases[0]).toMatchObject({
      id: "BIN-01-neutral",
      status: "passed",
      detail: "ok",
      screenshots: ["a.png"],
      title: "Neutral baseline",
    })
    expect(report.cases[1]).toMatchObject({
      id: "TOOL-01-read-deny",
      status: "failed",
      detail: "Expected blocked",
      screenshots: ["b.png"],
    })

    const legacy = toVscodeResults(report)
    expect(legacy).toEqual(LEGACY)
    expect(normalizeVscodeResults(LEGACY)).toEqual(normalizeVscodeResults(LEGACY, { selector: [] }))
  })

  test("supports explicit artifacts and cleanup when normalizing legacy results", () => {
    const report = normalizeVscodeResults(LEGACY, {
      artifactsDir: "/tmp/custom",
      reportPath: "/tmp/custom/normalized.json",
      cleanup: { status: "clean" },
      selector: ["BIN-01-"],
    })
    expect(report.artifacts.directory).toBe("/tmp/custom")
    expect(report.artifacts.report).toBe("/tmp/custom/normalized.json")
    expect(report.artifacts.vsix).toBe(LEGACY.vsix)
    expect(report.cleanup).toEqual({ status: "clean" })
    expect(report.selector).toEqual(["BIN-01-"])
  })

  test("rejects malformed legacy results and incompatible conversions", () => {
    expect(() => normalizeVscodeResults({ ...LEGACY, vsixSha256: "bad" })).toThrow(ReportError)
    expect(() => normalizeVscodeResults({ ...LEGACY, results: undefined })).toThrow(ReportError)
    const report = normalizeVscodeResults(LEGACY)
    expect(() => toVscodeResults(sampleReport(), { vsix: LEGACY.vsix })).toThrow(/client vscode/)
    expect(() => toVscodeResults({ ...report, commit: null }, { vsix: LEGACY.vsix })).toThrow(/requires a commit/)
    expect(() => toVscodeResults({ ...report, artifacts: { ...report.artifacts, vsix: undefined } })).toThrow(
      /requires the vsix path/,
    )
    expect(() => toVscodeResults({ ...report, platform: undefined }, { vsix: LEGACY.vsix })).toThrow(
      /requires a platform/,
    )
    expect(() =>
      toVscodeResults({ ...report, provenance: { ...report.provenance, versions: {} } }, { vsix: LEGACY.vsix }),
    ).toThrow(/versions.vscode/)
    expect(() =>
      toVscodeResults(
        {
          ...report,
          provenance: { ...report.provenance, digests: { vsix: LEGACY.vsixSha256 } },
        },
        { vsix: LEGACY.vsix },
      ),
    ).toThrow(/digests vsix and cli/)
  })

  test("maps unavailable and not_run statuses to legacy blocked results", () => {
    const report = createManagedPolicyReport(
      input({
        client: "vscode",
        versions: { vscode: "1.105.1" },
        digests: { vsix: LEGACY.vsixSha256, cli: LEGACY.bundledCliSha256 },
        cases: [
          { id: "CASE-1", status: "unavailable", detail: "missing tool", screenshots: [] },
          { id: "CASE-2", status: "not_run", detail: "stopped", screenshots: [] },
        ],
        artifacts: { directory: "/tmp/out" },
        cleanup: { status: "clean" },
      }),
    )
    const legacy = toVscodeResults(report, { platform: "linux-x64", vsix: "/tmp/out/kilo.vsix" })
    expect(legacy.results).toEqual([
      {
        id: "CASE-1",
        result: "blocked",
        screenshots: [],
        error: "missing tool",
      },
      {
        id: "CASE-2",
        result: "blocked",
        screenshots: [],
        error: "stopped",
      },
    ])
  })
})
