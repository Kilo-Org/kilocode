import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { validateManagedPolicyReport } from "../../../../kilo-e2e/src/managed-policy/report"
import { createConsentMarker, seedConsent, writeConsentMarker } from "./consent"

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

function tempRoot() {
  return mkdtempSync(join(realpathSync(tmpdir()), "kilo-matrix-"))
}

async function runMatrix(args: string[], env: Record<string, string>) {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "matrix.ts"), ...args], {
    cwd: import.meta.dir,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  return { code, out, err }
}

describe("matrix blocked and setup-failure reports", () => {
  test("writes a normalized blocked report for lab consent-blocked runs", async () => {
    const root = tempRoot()
    try {
      const state = join(root, "state")
      const artifacts = join(root, "artifacts")
      mkdirSync(state, { recursive: true })
      mkdirSync(artifacts, { recursive: true })
      const evidencePath = join(state, "evidence.json")
      writeFileSync(evidencePath, JSON.stringify(evidence))
      const shot = join(artifacts, "first-run.png")
      writeFileSync(shot, "png")
      const result = await runMatrix(["BIN-01-neutral"], {
        KILO_LAB_STATE: state,
        KILO_LAB_WORK: root,
        KILO_LAB_IDEA: join(root, "idea"),
        KILO_LAB_EVIDENCE: evidencePath,
        KILO_LAB_ARTIFACTS: artifacts,
        KILO_LAB_ARTIFACTS_HOST: artifacts,
        KILO_LAB_BLOCKED_DETAIL: "Consent marker is missing: /state/consent.json",
        KILO_LAB_BLOCKED_SCREENSHOT: shot,
        KILO_LAB_COMMIT: "a".repeat(40),
      })
      expect(result.code).toBe(0)
      const runs = readdirSync(artifacts).filter((name) => name.startsWith("policy-"))
      expect(runs).toHaveLength(1)
      const report = JSON.parse(readFileSync(join(artifacts, runs[0]!, "report.json"), "utf8"))
      validateManagedPolicyReport(report)
      expect(result.out).toContain("Report:")
      expect(report.client).toBe("jetbrains")
      expect(report.cases).toHaveLength(1)
      expect(report.cases[0]).toMatchObject({
        id: "BIN-01-neutral",
        status: "blocked",
        detail: "Consent required: Consent marker is missing: /state/consent.json",
      })
      expect(report.counts).toEqual({
        total: 1,
        passed: 0,
        failed: 0,
        blocked: 1,
        unavailable: 0,
        not_applicable: 0,
        not_run: 0,
      })
      expect(report.cleanup).toEqual({
        status: "skipped",
        detail: "Consent required before sessions started",
      })
      expect(report.artifacts.directory).toBe(join(artifacts, runs[0]!))
      expect(report.artifacts.screenshots).toContain(shot)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("blocked reports omit a missing screenshot path", async () => {
    const root = tempRoot()
    try {
      const state = join(root, "state")
      const artifacts = join(root, "artifacts")
      mkdirSync(state, { recursive: true })
      mkdirSync(artifacts, { recursive: true })
      const evidencePath = join(state, "evidence.json")
      writeFileSync(evidencePath, JSON.stringify(evidence))
      const result = await runMatrix(["BIN-01-neutral"], {
        KILO_LAB_STATE: state,
        KILO_LAB_WORK: root,
        KILO_LAB_IDEA: join(root, "idea"),
        KILO_LAB_EVIDENCE: evidencePath,
        KILO_LAB_ARTIFACTS: artifacts,
        KILO_LAB_ARTIFACTS_HOST: artifacts,
        KILO_LAB_BLOCKED_DETAIL: "Consent marker is missing",
        KILO_LAB_BLOCKED_SCREENSHOT: join(artifacts, "missing.png"),
        KILO_LAB_COMMIT: "a".repeat(40),
        KILO_LAB_FAILED_DETAIL: "",
      })
      expect(result.code).toBe(0)
      const runs = readdirSync(artifacts).filter((name) => name.startsWith("policy-"))
      expect(runs).toHaveLength(1)
      const report = JSON.parse(readFileSync(join(artifacts, runs[0]!, "report.json"), "utf8"))
      validateManagedPolicyReport(report)
      expect(report.artifacts.screenshots).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("writes a normalized failed report for lab consent setup failures", async () => {
    const root = tempRoot()
    try {
      const state = join(root, "state")
      const artifacts = join(root, "artifacts")
      mkdirSync(state, { recursive: true })
      mkdirSync(artifacts, { recursive: true })
      const evidencePath = join(state, "evidence.json")
      writeFileSync(evidencePath, JSON.stringify(evidence))
      const result = await runMatrix(["BIN-01-neutral"], {
        KILO_LAB_STATE: state,
        KILO_LAB_WORK: root,
        KILO_LAB_IDEA: join(root, "idea"),
        KILO_LAB_EVIDENCE: evidencePath,
        KILO_LAB_ARTIFACTS: artifacts,
        KILO_LAB_ARTIFACTS_HOST: artifacts,
        KILO_LAB_FAILED_DETAIL: "Consent bootstrap failed: IDE exited before opening the project",
        KILO_LAB_BLOCKED_DETAIL: "",
        KILO_LAB_BLOCKED_SCREENSHOT: "",
        KILO_LAB_COMMIT: "a".repeat(40),
      })
      expect(result.code).toBe(0)
      const runs = readdirSync(artifacts).filter((name) => name.startsWith("policy-"))
      expect(runs).toHaveLength(1)
      const report = JSON.parse(readFileSync(join(artifacts, runs[0]!, "report.json"), "utf8"))
      validateManagedPolicyReport(report)
      expect(report.cleanup).toEqual({
        status: "failed",
        detail: "Consent bootstrap failed: IDE exited before opening the project",
      })
      expect(report.cases[0]).toMatchObject({
        id: "BIN-01-neutral",
        status: "not_run",
        detail: "Consent bootstrap failed: IDE exited before opening the project",
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("failed setup reports cover missing binary and unreadable IDEA identity", async () => {
    for (const variant of ["binary", "idea"]) {
      const root = tempRoot()
      try {
        const state = join(root, "state")
        const artifacts = join(root, "artifacts")
        mkdirSync(state, { recursive: true })
        mkdirSync(artifacts, { recursive: true })
        const evidencePath = join(state, "evidence.json")
        writeFileSync(evidencePath, JSON.stringify(evidence))
        const result = await runMatrix(["BIN-01-neutral"], {
          KILO_LAB_STATE: state,
          KILO_LAB_WORK: root,
          KILO_LAB_IDEA: join(root, "idea"),
          KILO_LAB_BINARY: variant === "binary" ? "" : "/bin/true",
          KILO_LAB_EVIDENCE: evidencePath,
          KILO_LAB_ARTIFACTS: artifacts,
          KILO_LAB_ARTIFACTS_HOST: artifacts,
          KILO_LAB_COMMIT: "a".repeat(40),
          KILO_LAB_BLOCKED_DETAIL: "",
          KILO_LAB_BLOCKED_SCREENSHOT: "",
          KILO_LAB_FAILED_DETAIL: "",
        })
        expect(result.code).toBe(1)
        const runs = readdirSync(artifacts).filter((name) => name.startsWith("policy-"))
        expect(runs).toHaveLength(1)
        const report = JSON.parse(readFileSync(join(artifacts, runs[0]!, "report.json"), "utf8"))
        validateManagedPolicyReport(report)
        const expected = variant === "binary" ? "KILO_LAB_BINARY is not set" : "product-info.json"
        expect(report.cleanup.status).toBe("failed")
        expect(report.cleanup.detail).toContain(expected)
        expect(report.cases[0]).toMatchObject({ id: "BIN-01-neutral", status: "not_run" })
        expect(report.cases[0].detail).toContain(expected)
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  })

  test("finalizes the report when setup fails before sessions start", async () => {
    const root = tempRoot()
    try {
      const state = join(root, "state")
      const ideaDir = join(root, "idea")
      const artifacts = join(root, "artifacts")
      mkdirSync(join(state, "home"), { recursive: true })
      mkdirSync(join(state, "config"), { recursive: true })
      mkdirSync(ideaDir, { recursive: true })
      mkdirSync(artifacts, { recursive: true })
      const idea = { version: "2026.1", build: "261.22158.277", sha: sha("5") }
      writeFileSync(
        join(ideaDir, "product-info.json"),
        JSON.stringify({ version: idea.version, buildNumber: idea.build }),
      )
      writeFileSync(join(root, "idea.sha256"), idea.sha)
      seedConsent(join(state, "home"), join(state, "config"), {
        agreementVersion: "2.0",
        consentVersion: "1.1",
        build: idea.build,
        timestamp: Date.now(),
      })
      writeConsentMarker(
        join(state, "consent.json"),
        createConsentMarker({
          idea,
          agreementVersion: "2.0",
          consentVersion: "1.1",
          screenshots: [join(state, "home", "project.png")],
        }),
      )
      const evidencePath = join(state, "evidence.json")
      writeFileSync(evidencePath, JSON.stringify(evidence))
      const lock = join(artifacts, "policy-headful.lock")
      writeFileSync(lock, "999999")
      const result = await runMatrix(["BIN-01-neutral"], {
        KILO_LAB_STATE: state,
        KILO_LAB_WORK: root,
        KILO_LAB_IDEA: ideaDir,
        KILO_LAB_BINARY: "/bin/true",
        KILO_LAB_EVIDENCE: evidencePath,
        KILO_LAB_ARTIFACTS: artifacts,
        KILO_LAB_ARTIFACTS_HOST: artifacts,
        KILO_LAB_COMMIT: "a".repeat(40),
        KILO_LAB_BLOCKED_DETAIL: "",
        KILO_LAB_BLOCKED_SCREENSHOT: "",
      })
      expect(result.code).toBe(1)
      expect(result.err).toContain("Headful policy lab already active")
      const runs = readdirSync(artifacts).filter((name) => name.startsWith("policy-") && name !== "policy-headful.lock")
      expect(runs).toHaveLength(1)
      const report = JSON.parse(readFileSync(join(artifacts, runs[0]!, "report.json"), "utf8"))
      validateManagedPolicyReport(report)
      expect(report.cleanup).toMatchObject({ status: "failed" })
      expect(report.cleanup.detail).toContain("Headful policy lab already active")
      expect(report.cases[0]).toMatchObject({ id: "BIN-01-neutral", status: "not_run" })
      expect(report.cases[0].detail).toContain("Headful policy lab already active")
      expect(readFileSync(lock, "utf8")).toBe("999999")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
