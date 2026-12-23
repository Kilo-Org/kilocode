import { describe, expect, test } from "bun:test"
import {
  MANAGED_POLICY_EXIT_CODES,
  managedPolicyExitCode,
  validateManagedPolicyReport,
} from "../../../../kilo-e2e/src/managed-policy/report"
import { buildMatrixReport, matrixCommit, matrixProvenance, matrixStatus, type MatrixCaseInput } from "./report"

const sha = (char: string) => char.repeat(64)

const evidence = {
  pluginVersion: "7.2.1-rc.24",
  pluginZipSha: sha("1"),
  cliVersion: "7.10.0",
  platform: "linux-arm64",
  coreArchiveSha: sha("2"),
  coreBinarySha: sha("3"),
  coreVersion: "7.10.0",
  ideaVersion: "2026.1",
  ideaBuild: "261.22158.277",
  ideaSha: sha("4"),
  steroidVersion: "0.102.0",
  kernel: "Linux 6.12.76-linuxkit",
  arch: "arm64",
  installedAt: "2026-12-21T20:08:59.984Z",
}

const rows: MatrixCaseInput[] = [
  {
    id: "BIN-01-neutral",
    title: "Neutral baseline",
    status: "PASS",
    detail: "ok",
    shots: ["BIN-01-neutral"],
    requests: 2,
    tools: 1,
    mcp: 0,
    revisions: 3,
  },
  { id: "BIN-04-ask", title: "Ask", status: "FAIL", detail: "Expected blocked", shots: [] },
  { id: "TOOL-01-read-deny", status: "UNAVAILABLE", detail: "missing tool", shots: [] },
  { id: "CFG-01-byok", status: "NOT_APPLICABLE", detail: "not applicable", shots: [] },
  { id: "MCP-01-baseline", status: "NOT_RUN", detail: "not executed", shots: [] },
  { id: "RL-01-reload", status: "BLOCKED", detail: "consent required", shots: [] },
]

describe("normalized JetBrains matrix report", () => {
  test("maps legacy rows to the shared report contract while preserving details", () => {
    const report = buildMatrixReport({
      evidence,
      shell: "/bin/bash",
      selector: ["BIN-01-neutral", "MCP"],
      cases: rows,
      artifacts: {
        directory: "/out/policy-abc",
        screenshots: ["/out/policy-abc/first-run.png"],
        logs: ["/out/policy-abc/logs/default.log"],
      },
      commit: "A".repeat(40),
      cleanup: { status: "clean" },
    })
    expect(validateManagedPolicyReport(report)).toEqual(report)
    expect(report.schemaVersion).toBe(1)
    expect(report.client).toBe("jetbrains")
    expect(report.commit).toBe("a".repeat(40))
    expect(report.platform).toBe("linux-arm64")
    expect(report.selector).toEqual(["BIN-01-neutral", "MCP"])
    expect(report.provenance).toEqual({
      versions: {
        idea: "2026.1",
        ideaBuild: "261.22158.277",
        plugin: "7.2.1-rc.24",
        cli: "7.10.0",
        core: "7.10.0",
        steroid: "0.102.0",
        kernel: "Linux 6.12.76-linuxkit",
        arch: "arm64",
      },
      digests: {
        idea: sha("4"),
        pluginZip: sha("1"),
        coreArchive: sha("2"),
        coreBinary: sha("3"),
      },
    })
    expect(report.counts).toEqual({
      total: 6,
      passed: 1,
      failed: 1,
      blocked: 1,
      unavailable: 1,
      not_applicable: 1,
      not_run: 1,
    })
    expect(report.cases.map((row) => row.status)).toEqual([
      "passed",
      "failed",
      "unavailable",
      "not_applicable",
      "not_run",
      "blocked",
    ])
    expect(report.cases[0]).toMatchObject({
      id: "BIN-01-neutral",
      status: "passed",
      detail: "ok",
      title: "Neutral baseline",
      shots: ["BIN-01-neutral"],
      screenshots: ["/out/policy-abc/img/BIN-01-neutral.png"],
      requests: 2,
      tools: 1,
      mcp: 0,
      revisions: 3,
    })
    expect(report.cases[1]).toMatchObject({
      id: "BIN-04-ask",
      status: "failed",
      detail: "Expected blocked",
      shots: [],
      screenshots: [],
    })
    expect(report.artifacts).toEqual({
      directory: "/out/policy-abc",
      report: "/out/policy-abc/report.json",
      screenshots: ["/out/policy-abc/img/BIN-01-neutral.png", "/out/policy-abc/first-run.png"],
      logs: ["/out/policy-abc/logs/default.log"],
    })
    expect(report.cleanup).toEqual({ status: "clean" })
    expect(report).toMatchObject({
      mode: "packaged-headful-docker",
      ide: "2026.1 (261.22158.277)",
      shell: "/bin/bash",
      pluginVersion: "7.2.1-rc.24",
      pluginZipSha: sha("1"),
      ideaSha: sha("4"),
      legacyCounts: { PASS: 1, FAIL: 1, UNAVAILABLE: 1, NOT_APPLICABLE: 1, NOT_RUN: 1, BLOCKED: 1 },
    })
    expect(managedPolicyExitCode(report)).toBe(MANAGED_POLICY_EXIT_CODES.failed)
  })

  test("derives exit codes from normalized counts and cleanup", () => {
    const pass = buildMatrixReport({
      evidence,
      shell: "/bin/bash",
      selector: [],
      cases: [
        { id: "A", status: "PASS", detail: "ok" },
        { id: "B", status: "NOT_APPLICABLE", detail: "n/a" },
      ],
      artifacts: { directory: "/out/ok" },
      commit: null,
    })
    expect(pass.commit).toBeNull()
    expect(pass.cases[0]!.screenshots).toEqual([])
    expect(pass.cleanup).toEqual({ status: "skipped" })
    expect(managedPolicyExitCode(pass)).toBe(MANAGED_POLICY_EXIT_CODES.passed)
    const failedCleanup = buildMatrixReport({
      evidence,
      shell: "/bin/bash",
      selector: [],
      cases: [{ id: "A", status: "PASS", detail: "ok" }],
      artifacts: { directory: "/out/cleanup" },
      commit: null,
      cleanup: { status: "failed", detail: "container left behind" },
    })
    expect(managedPolicyExitCode(failedCleanup)).toBe(MANAGED_POLICY_EXIT_CODES.failed)
    const blocked = buildMatrixReport({
      evidence,
      shell: "/bin/bash",
      selector: ["BIN-01-neutral"],
      cases: [{ id: "A", status: "BLOCKED", detail: "Consent required", shots: [] }],
      artifacts: { directory: "/out/blocked" },
      commit: null,
      cleanup: { status: "skipped", detail: "Consent required before sessions started" },
    })
    expect(blocked.counts.blocked).toBe(1)
    expect(managedPolicyExitCode(blocked)).toBe(MANAGED_POLICY_EXIT_CODES.failed)
    expect(managedPolicyExitCode(blocked, { consentRequired: true })).toBe(MANAGED_POLICY_EXIT_CODES.consent)
  })

  test("validates provenance inputs and commit format", () => {
    expect(matrixStatus("PASS")).toBe("passed")
    expect(matrixStatus("BLOCKED")).toBe("blocked")
    expect(matrixProvenance(evidence).digests.pluginZip).toBe(sha("1"))
    expect(matrixCommit(null)).toBeNull()
    expect(matrixCommit("")).toBeNull()
    expect(matrixCommit("b".repeat(40))).toBe("b".repeat(40))
    expect(() => matrixCommit("not-a-commit")).toThrow("KILO_LAB_COMMIT must be a 40-character git commit SHA")
    expect(() => matrixProvenance({ ...evidence, pluginZipSha: "bad" })).toThrow(
      "Lab evidence has invalid pluginZipSha sha256",
    )
    expect(() => matrixProvenance({ ...evidence, ideaSha: undefined })).toThrow("Lab evidence is missing ideaSha")
    expect(() =>
      buildMatrixReport({
        evidence: { ...evidence, coreBinarySha: "bad" },
        shell: "/bin/bash",
        selector: [],
        cases: [],
        artifacts: { directory: "/out" },
      }),
    ).toThrow("Lab evidence has invalid coreBinarySha sha256")
  })
})
