import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { createWriteStream, existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  v2CaseSupport,
  validateManagedPolicyManifest,
  type ManagedPolicyReport,
} from "@kilocode/kilo-e2e/managed-policy"
import { artifactsRoot, helpText, parseArgs } from "../test/managed-policy-e2e/cli"
import {
  DockerError,
  containerCleanupArgs,
  containerRunArgs,
  containerUser,
  dockerPreflight,
  dockerTarget,
  imageBuildArgs,
  imageInspectArgs,
  imagePlatformMatches,
  mountArgs,
  parseSecurityOptions,
  portArgs,
} from "../test/managed-policy-e2e/docker"
import { enforceCaseEvidence, isPng, screenshotPath, sha256File, validateScreenshots, verifyReportEvidence } from "../test/managed-policy-e2e/evidence"
import { SetupError, UsageError } from "../test/managed-policy-e2e/errors"
import { cdpTimeoutFailure, displayPaths, fallbackResults, finalizeResults, outcomeMessage } from "../test/managed-policy-e2e/diagnostics"
import { cdpUrl, installArgs, launchArgs } from "../test/managed-policy-e2e/launch"
import {
  assertReportMatchesRun,
  buildReport,
  containerExitCode,
  exitCode,
  mergeCleanup,
  writeReports,
  type CaseResult,
} from "../test/managed-policy-e2e/report"
import {
  assertDockerHost,
  assertTargetBinary,
  builtCliBinary,
  builtVsix,
  containerArgs,
  containerEnv,
  containerName,
  containerPlan,
  elfArch,
  imageArgs,
  imageBuildPlan,
  linuxBuildSteps,
  resolveTarget,
  VSCODE_COMMIT,
  VSCODE_SHA256,
  VSCODE_VERSION,
} from "../test/managed-policy-e2e/plan"
import { catalogStatus, formatList, listScenarios, resolveSelection } from "../test/managed-policy-e2e/selection"
import { verify } from "../test/managed-policy-e2e/verify-vsix"

type Zip = { addBuffer(buffer: Buffer, name: string): void; end(): void; outputStream: NodeJS.ReadableStream }
type Yazl = { ZipFile: new () => Zip }

function tempDir(prefix: string) {
  return mkdtempSync(join(tmpdir(), prefix))
}

function loadManifest() {
  const path = fileURLToPath(new URL("../../kilo-e2e/manifest/managed-policy.v1.json", import.meta.url))
  return validateManagedPolicyManifest(JSON.parse(readFileSync(path, "utf8")))
}

function pngBytes() {
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from([0])])
}

function passedCase(id = "BIN-01-neutral"): CaseResult {
  return {
    id,
    title: "Fixture case",
    group: "BIN",
    result: "passed",
    attribution: "n/a",
    expected: "fixture",
    screenshots: [`${id}.png`],
    observed: "ok",
  }
}

function fixtureReport(artifacts: string, results: CaseResult[], cleanup: ManagedPolicyReport["cleanup"] = { status: "clean" }) {
  writeFileSync(join(artifacts, "fixture.vsix"), "vsix")
  const vsixDigest = sha256File(join(artifacts, "fixture.vsix"))
  for (const row of results) {
    for (const name of row.screenshots) {
      const file = join(artifacts, name)
      if (!name.includes("..") && !name.startsWith("missing") && !existsSync(file)) writeFileSync(file, pngBytes())
    }
  }
  return buildReport({
    commit: "a".repeat(40),
    platform: "linux/arm64",
    versions: { vscode: VSCODE_VERSION, vscodeCommit: VSCODE_COMMIT, shell: "/bin/bash", bash: "5.2.15" },
    digests: { vsix: vsixDigest, cli: "c".repeat(64) },
    selector: [],
    results,
    directory: artifacts,
    report: "report.json",
    vsix: "fixture.vsix",
    cleanup,
  })
}

async function makeVsix(file: string, entries: Record<string, Buffer>) {
  const require = createRequire(import.meta.url)
  const load = createRequire(require.resolve("@vscode/vsce"))
  const yazl = load("yazl") as Yazl
  const zip = new yazl.ZipFile()
  for (const [name, buffer] of Object.entries(entries)) zip.addBuffer(buffer, name)
  const done = new Promise<void>((resolve, reject) => {
    const stream = createWriteStream(file)
    stream.on("finish", () => resolve())
    stream.on("error", reject)
    zip.outputStream.pipe(stream)
  })
  zip.end()
  await done
}

describe("managed policy e2e CLI parsing", () => {
  test("parses selectors, artifact options, platform and env aliases", () => {
    const options = parseArgs(
      ["--only", "BIN-01-neutral,RL-", "--artifacts", "/tmp/out", "--platform=linux/amd64", "SHA-"],
      { KILO_MANAGED_POLICY_E2E_ALLOW_BLOCKED: "1" },
    )
    expect(options.help).toBe(false)
    expect(options.selectors).toEqual(["BIN-01-neutral", "RL-", "SHA-"])
    expect(options.artifacts).toBe("/tmp/out")
    expect(options.platform).toBe("linux/amd64")
    expect(options.allowBlocked).toBe(true)
    expect(parseArgs([], { KILO_MANAGED_POLICY_E2E_ONLY: "TOOL-" }).selectors).toEqual(["TOOL-"])
    expect(parseArgs([], { KILO_MANAGED_POLICY_E2E_SKIP_BUILD: "1" }).noBuild).toBe(true)
    expect(artifactsRoot({ ...options, artifacts: "/tmp/out" })).toBe(resolve("/tmp/out"))
    expect(artifactsRoot(parseArgs([]), "/tmp").endsWith("kilo-managed-policy-e2e")).toBe(true)
  })

  test("rejects unknown options and missing values with usage errors", () => {
    expect(() => parseArgs(["--native"])).toThrow(UsageError)
    expect(() => parseArgs(["--only"])).toThrow(UsageError)
    expect(() => parseArgs(["--artifacts="])).toThrow(UsageError)
    expect(() => parseArgs(["--artifacts", ""])).toThrow(UsageError)
    expect(() => parseArgs(["--platform", " "])).toThrow(UsageError)
    expect(() => parseArgs([","])).toThrow(UsageError)
  })

  test("help text documents the Docker runner entry points and exit codes", () => {
    const text = helpText()
    expect(text).toContain("bun run e2e:vscode")
    expect(text).toContain("--list")
    expect(text).toContain("--no-build")
    expect(text).toContain("Exit codes: 0 passed, 1 failed")
    expect(text).not.toContain("--native")
  })
})

describe("managed policy manifest selection", () => {
  const manifest = loadManifest()
  const notApplicable = Object.values(manifest.v2.caseSupport).filter((entry) => entry.status === "not_applicable")

  test("exposes the complete versioned matrix and history catalog", () => {
    const catalog = listScenarios(manifest)
    expect(manifest.cases).toHaveLength(106)
    expect(manifest.history).toHaveLength(3)
    expect(catalog).toHaveLength(109)
    expect(notApplicable).toHaveLength(19)
    const rows = resolveSelection(manifest)
    expect(rows.rows).toHaveLength(109)
    expect(rows.cases).toHaveLength(106)
    expect(rows.chat).toHaveLength(84)
    expect(rows.ui).toHaveLength(18)
    expect(rows.reload.size).toBe(4)
    expect(rows.history).toHaveLength(3)
    const marked = rows.rows.filter((row) => catalogStatus(row)?.startsWith("not_applicable"))
    expect(marked).toHaveLength(19)
  })

  test("selects exact IDs, prefixes, groups, and rejects unknown selectors", () => {
    const exact = resolveSelection(manifest, ["BIN-01-neutral"])
    expect(exact.rows.map((row) => row.id)).toEqual(["BIN-01-neutral"])
    expect(exact.tokens).toEqual(["BIN-01-neutral"])
    expect(resolveSelection(manifest, ["MCP-"]).rows.every((row) => row.id.startsWith("MCP-"))).toBe(true)
    expect(resolveSelection(manifest, ["RELOAD"]).rows.map((row) => row.id)).toEqual([
      "RL-01-reload-policy-ui",
      "RL-02-reload-dollars",
      "RL-03-policy-revision-mid-prompt",
      "RL-04-reload-unrestricted",
    ])
    expect(resolveSelection(manifest, ["HIST"]).rows.map((row) => row.id).sort()).toEqual([
      "HIST-01-org-history-visibility",
      "HIST-02-org-history-scope-reconnect-expiry",
      "HIST-03-org-history-agent-manager-restore",
    ])
    expect(() => listScenarios(manifest, ["does-not-exist"])).toThrow(UsageError)
    expect(resolveSelection(manifest, ["TOOL-lsp-deny"]).rows.map((row) => row.id)).toEqual(["TOOL-lsp-deny"])
  })

  test("v2 case support marks the documented not-applicable tool cases with reasons", () => {
    const support = v2CaseSupport("TOOL-lsp-deny")
    expect(support.status).toBe("not_applicable")
    expect(support.reason).toContain("no lsp tool")
    const line = formatList(listScenarios(manifest, ["TOOL-lsp-deny"]))
    expect(line).toContain("TOOL-lsp-deny\tTOOL\t")
    expect(line).toContain("not_applicable:")
  })
})

describe("managed policy build and container plans", () => {
  test("resolves Docker targets and v2 build steps", () => {
    expect(resolveTarget(undefined, "arm64")).toEqual({ arch: "arm64", target: "linux-arm64", platform: "linux/arm64" })
    expect(resolveTarget(undefined, "x64")).toEqual({ arch: "x64", target: "linux-x64", platform: "linux/amd64" })
    expect(resolveTarget("linux/amd64", "arm64").target).toBe("linux-x64")
    expect(() => resolveTarget("linux/386")).toThrow(UsageError)
    expect(() => dockerTarget("mips")).toThrow(DockerError)
    const target = resolveTarget("linux/arm64")
    expect(builtCliBinary("/repo/packages/kilo-cli", target)).toBe(
      join("/repo/packages/kilo-cli", "dist", "cli-linux-arm64", "bin", "kilo2"),
    )
    expect(builtVsix("/repo/packages/kilo-vscode", target)).toBe(
      join("/repo/packages/kilo-vscode", "out", "kilo-vscode-linux-arm64.vsix"),
    )
    const cliDir = fileURLToPath(new URL("../../kilo-cli", import.meta.url))
    const steps = linuxBuildSteps({ target, cliDir, vscodeDir: "/vscode" })
    expect(steps.map((step) => step.name)).toEqual([
      "install-cli-deps",
      "install-watcher-deps",
      "build-cli",
      "package-vsix",
    ])
    expect(steps[0]!.args).toContain("--no-save")
    expect(steps[0]!.args.some((arg) => arg.startsWith("@opencode/pty@"))).toBe(true)
    expect(steps[1]!.cwd.endsWith("kilo-indexing")).toBe(true)
    expect(steps[2]!.args).toEqual([
      "run",
      "script/build.ts",
      "--target=opencode-linux-arm64",
      "--skip-install",
      "--skip-web-ui",
    ])
    expect(steps[2]!.env.KILO_SKIP_BUNDLED_BWRAP).toBe("1")
    expect(steps[3]!.args).toEqual(["script/package.ts", "--target=linux-arm64"])
  })

  test("rejects Windows hosts for the Docker runner", () => {
    expect(() => assertDockerHost("win32")).toThrow(UsageError)
    expect(() => assertDockerHost("darwin")).not.toThrow()
    expect(() => assertDockerHost("linux")).not.toThrow()
  })

  test("checks ELF architecture for the bundled runtime", () => {
    const elf = new Uint8Array(20)
    elf.set([0x7f, 0x45, 0x4c, 0x46, 2, 1])
    elf[18] = 0x3e
    expect(elfArch(elf)).toBe("x64")
    expect(elfArch(new Uint8Array(4))).toBeUndefined()
    const arm = new Uint8Array(elf)
    arm[18] = 0xb7
    arm[19] = 0
    expect(elfArch(arm)).toBe("arm64")
    expect(() => assertTargetBinary(elf, resolveTarget("linux/x64"))).not.toThrow()
    expect(() => assertTargetBinary(elf, resolveTarget("linux/arm64"))).toThrow(SetupError)
    expect(() => assertTargetBinary(new TextEncoder().encode("#!/bin/sh"), resolveTarget("linux/arm64"))).toThrow(SetupError)
  })

  test("builds the pinned VS Code image and isolates the container", () => {
    const target = resolveTarget("linux/arm64")
    const dockerA = tempDir("kilo-docker-a-")
    const dockerB = tempDir("kilo-docker-b-")
    writeFileSync(join(dockerA, "Dockerfile"), "FROM oven/bun:1.4.4-slim\n")
    writeFileSync(join(dockerB, "Dockerfile"), "FROM oven/bun:1.4.4-slim\nRUN true\n")
    expect(imageBuildPlan({ target, dockerDir: dockerA }).image).not.toBe(
      imageBuildPlan({ target, dockerDir: dockerB }).image,
    )
    const image = imageBuildPlan({ target, dockerDir: dockerA })
    expect(image.image).toContain(VSCODE_VERSION)
    expect(image.platform).toBe("linux/arm64")
    expect(image.buildArgs?.VSCODE_VERSION).toBe(VSCODE_VERSION)
    expect(image.buildArgs?.VSCODE_SHA_ARM64).toBe(VSCODE_SHA256.arm64)
    expect(image.buildArgs?.VSCODE_SHA_X64).toBe(VSCODE_SHA256.x64)
    expect(image.image).toContain(VSCODE_VERSION)
    const args = imageArgs({ target, dockerDir: dockerA })
    expect(args).toContain("--platform")
    expect(args).toContain("linux/arm64")
    expect(args).toContain("VSCODE_SHA_ARM64=" + VSCODE_SHA256.arm64)
    const env = containerEnv({
      target,
      hostArtifacts: "/tmp/artifacts",
      vsix: "/tmp/artifacts/vsix.vsix",
      cliSha: "c".repeat(64),
      vsixSha: "d".repeat(64),
      commit: "a".repeat(40),
      selectors: ["BIN-01-neutral"],
      allowBlocked: false,
    })
    expect(env.KILO_E2E_VSIX).toBe("/artifacts/vsix.vsix")
    expect(env.KILO_E2E_EXPECTED_CLI_SHA).toBe("c".repeat(64))
    expect(env.KILO_E2E_EXPECTED_VSIX_SHA).toBe("d".repeat(64))
    expect(env.KILO_E2E_SELECTORS).toBe("BIN-01-neutral")
    expect(env.KILO_E2E_ALLOW_BLOCKED).toBe("0")
    const plan = containerPlan({
      target,
      artifacts: "/tmp/artifacts",
      name: "kilo-vscode-policy-test",
      env,
      securityOptions: [],
      uid: 1000,
      gid: 1000,
    })
    expect(plan.uid).toBe(1000)
    expect(plan.gid).toBe(1000)
    expect(plan.network).toBe("none")
    expect(plan.capDrop).toEqual(["ALL"])
    expect(plan.securityOpt).toEqual(["no-new-privileges"])
    expect(plan.mounts).toEqual([{ source: "/tmp/artifacts", target: "/artifacts" }])
    expect(plan.command).toEqual(["bun", "/artifacts/driver/driver.js"])
    expect(containerPlan({ target, artifacts: "/tmp/artifacts", name: "n", env, image: "custom:tag" }).image).toBe(
      "custom:tag",
    )
    const runArgsList = containerArgs({
      target,
      artifacts: "/tmp/artifacts",
      name: "kilo-vscode-policy-test",
      env,
      uid: 1000,
      gid: 1000,
    })
    expect(runArgsList).toContain("--network")
    expect(runArgsList).toContain("--cap-drop")
    expect(runArgsList).toContain("--security-opt")
    expect(runArgsList).toContain("--user")
    expect(runArgsList).toContain("1000:1000")
    const rootless = containerArgs({
      target,
      artifacts: "/tmp/artifacts",
      name: "kilo-vscode-policy-test",
      env,
      securityOptions: ["name=rootless"],
      uid: 1000,
      gid: 1000,
    })
    expect(rootless).not.toContain("--user")
    expect(containerName("abc123/def ghi")).toMatch(/^kilo-vscode-policy-/)
  })
})

describe("managed policy docker helpers", () => {
  test("validates mounts, loopback ports, env, and run options", () => {
    expect(mountArgs([{ source: "/a", target: "/b", readOnly: true }])).toEqual(["-v", "/a:/b:ro"])
    expect(() => mountArgs([{ source: "/a:b", target: "/b" }])).toThrow(DockerError)
    expect(portArgs([{ host: 9222, container: 9222 }])).toEqual(["-p", "127.0.0.1:9222:9222"])
    expect(() => portArgs([{ host: 9222, container: 9222, hostIp: "0.0.0.0" }])).toThrow(DockerError)
    expect(() => portArgs([{ host: 0, container: 9222 }])).toThrow(DockerError)
    const args = containerRunArgs({
      image: "img",
      name: "policy-runner",
      mounts: [{ source: "/host/artifacts", target: "/artifacts" }],
      env: { KILO_E2E_SELECTORS: "BIN-01-neutral" },
      workdir: "/artifacts",
      command: ["bun", "/artifacts/driver/driver.js"],
      capDrop: ["ALL"],
      securityOpt: ["no-new-privileges"],
      network: "none",
      uid: 1000,
      gid: 1000,
    })
    expect(args[0]).toBe("run")
    expect(args).toContain("--rm")
    expect(args).toContain("--init")
    expect(args).toContain("KILO_E2E_SELECTORS=BIN-01-neutral")
    expect(args).toContain("--user")
    expect(args.slice(-5)).toEqual(["--workdir", "/artifacts", "img", "bun", "/artifacts/driver/driver.js"])
  })

  test("rejects unsafe names and security options that could disable isolation", () => {
    expect(() => containerRunArgs({ image: "img", name: "bad name" })).toThrow(DockerError)
    expect(() => containerRunArgs({ image: "img", securityOpt: ["seccomp=--unconfined"] })).toThrow(DockerError)
    expect(() => imageBuildArgs({ image: "img", context: "." })).not.toThrow()
    expect(() => imageBuildArgs({ image: "img", context: ".", buildArgs: { "BAD-NAME": "1" } })).toThrow(DockerError)
    expect(() => containerRunArgs({ image: "img", env: { "BAD-NAME": "1" } })).toThrow(DockerError)
    expect(() => containerCleanupArgs("")).toThrow(DockerError)
  })

  test("inspects images with platform matching and rootless detection", async () => {
    expect(imageInspectArgs("img")).toEqual(["image", "inspect", "--format", "{{.Os}}/{{.Architecture}}", "img"])
    expect(imagePlatformMatches("linux/arm64\n", "linux/arm64")).toBe(true)
    expect(imagePlatformMatches("linux/amd64", "linux/arm64")).toBe(false)
    expect(parseSecurityOptions('["name=seccomp","name=rootless"]')).toEqual(["name=seccomp", "name=rootless"])
    expect(containerUser({ securityOptions: ["name=rootless"], uid: 1000, gid: 1000 })).toBeUndefined()
    expect(containerUser({ securityOptions: [], uid: 1000, gid: 1000 })).toBe("1000:1000")
    expect(() => containerUser({ securityOptions: [], uid: -1, gid: 1000 })).toThrow(DockerError)
    const unavailable = await dockerPreflight({
      exec: async () => ({ code: 1, stdout: "", stderr: "Cannot connect to the Docker daemon" }),
    })
    expect(unavailable.available).toBe(false)
    expect(unavailable.error).toContain("Cannot connect")
    const available = await dockerPreflight({
      exec: async () => ({ code: 0, stdout: '["name=seccomp","name=rootless"]', stderr: "" }),
    })
    expect(available).toMatchObject({ available: true, rootless: true })
  })
})

describe("managed policy VSIX verification", () => {
  test("verifies the embedded bundled runtime digest and rejects mismatches", async () => {
    const dir = tempDir("kilo-vsix-test-")
    const binary = join(dir, "kilo2")
    writeFileSync(binary, "runtime-bytes")
    const vsix = join(dir, "test.vsix")
    await makeVsix(vsix, { "extension/bin/kilo2": Buffer.from("runtime-bytes"), "extension/package.json": Buffer.from("{}") })
    await expect(verify({ file: vsix, binary, entry: "extension/bin/kilo2" })).resolves.toBe(
      createHash("sha256").update("runtime-bytes").digest("hex"),
    )
    writeFileSync(binary, "other-bytes")
    await expect(verify({ file: vsix, binary, entry: "extension/bin/kilo2" })).rejects.toThrow("embeds extension/bin/kilo2")
    await expect(verify({ file: vsix, binary, entry: "extension/bin/missing" })).rejects.toThrow("must contain exactly one")
    await expect(verify({ file: join(dir, "missing.vsix"), binary, entry: "extension/bin/kilo2" })).rejects.toThrow()
  })
})

describe("managed policy evidence and report validation", () => {
  test("a deliberately failing assertion is reported failed and exits nonzero", () => {
    const artifacts = tempDir("kilo-report-fail-")
    const failed: CaseResult = {
      ...passedCase(),
      result: "failed",
      error: "Deliberate assertion failure: expected allow, observed deny",
    }
    const report = fixtureReport(artifacts, [failed])
    expect(report.counts.failed).toBe(1)
    expect(exitCode(report)).toBe(1)
    expect(containerExitCode({ report, containerCode: 0, interrupted: false })).toBe(1)
  })

  test("missing artifacts or evidence must not pass", async () => {
    const artifacts = tempDir("kilo-report-missing-")
    const missing: CaseResult = { ...passedCase(), screenshots: ["missing.png"] }
    const report = fixtureReport(artifacts, [missing])
    expect(validateScreenshots.bind(null, report, artifacts)).toThrow(SetupError)
    const enforced = enforceCaseEvidence([missing], artifacts)
    expect(enforced[0]!.result).toBe("failed")
    expect(enforced[0]!.error).toContain("Missing screenshot evidence")
    const enforcedReport = fixtureReport(artifacts, [enforced[0]!])
    expect(validateScreenshots.bind(null, enforcedReport, artifacts)).toThrow(SetupError)
    await writeReports({ directory: artifacts, report })
    expect(verifyReportEvidence.bind(null, report, artifacts)).toThrow(SetupError)
  })

  test("rejects path traversal, invalid PNGs, missing logs, and missing VSIX", async () => {
    const artifacts = tempDir("kilo-report-paths-")
    expect(screenshotPath(artifacts, "../escape.png")).toBeUndefined()
    expect(screenshotPath(artifacts, "/abs.png")).toBeUndefined()
    expect(screenshotPath(artifacts, "case.png")).toBe(join(artifacts, "case.png"))
    writeFileSync(join(artifacts, "bad.png"), "not png")
    expect(isPng(join(artifacts, "bad.png"))).toBe(false)
    const report = fixtureReport(artifacts, [{ ...passedCase(), screenshots: ["bad.png"] }])
    expect(validateScreenshots.bind(null, report, artifacts)).toThrow(SetupError)
    const noVsix = fixtureReport(tempDir("kilo-report-novsix-"), [passedCase()])
    writeFileSync(join(noVsix.artifacts.directory, "fixture.vsix"), "")
    const missingVsixReport = buildReport({
      commit: "a".repeat(40),
      platform: "linux/arm64",
      versions: { vscode: VSCODE_VERSION },
      digests: { vsix: "b".repeat(64), cli: "c".repeat(64) },
      selector: [],
      results: [passedCase()],
      directory: noVsix.artifacts.directory,
      report: "report.json",
      vsix: "missing.vsix",
      cleanup: { status: "clean" },
    })
    expect(validateScreenshots.bind(null, missingVsixReport, noVsix.artifacts.directory)).toThrow("VSIX")
    const wrongDigestReport = fixtureReport(artifacts, [passedCase()])
    const wrongDigest = buildReport({
      commit: "a".repeat(40),
      platform: "linux/arm64",
      versions: { vscode: VSCODE_VERSION },
      digests: { vsix: "b".repeat(64), cli: "c".repeat(64) },
      selector: [],
      results: [passedCase()],
      directory: artifacts,
      report: "report.json",
      vsix: "fixture.vsix",
      cleanup: { status: "clean" },
    })
    expect(validateScreenshots.bind(null, wrongDigest, artifacts)).toThrow("VSIX digest")
    expect(wrongDigestReport.provenance.digests.vsix).not.toBe("b".repeat(64))
    const outside = tempDir("kilo-report-outside-")
    writeFileSync(join(outside, "outside.png"), pngBytes())
    symlinkSync(join(outside, "outside.png"), join(artifacts, "escape.png"))
    symlinkSync(join(outside, "outside.png"), join(artifacts, "escape.vsix"))
    expect(screenshotPath(artifacts, "escape.png")).toBeUndefined()
    expect(isPng(join(artifacts, "escape.png"))).toBe(false)
    const escapedReport = buildReport({
      commit: "a".repeat(40),
      platform: "linux/arm64",
      versions: { vscode: VSCODE_VERSION },
      digests: { vsix: "b".repeat(64), cli: "c".repeat(64) },
      selector: [],
      results: [{ ...passedCase(), screenshots: ["escape.png"] }],
      directory: artifacts,
      report: "report.json",
      vsix: "fixture.vsix",
      cleanup: { status: "clean" },
    })
    expect(validateScreenshots.bind(null, escapedReport, artifacts)).toThrow(SetupError)
    const escapedVsix = buildReport({
      commit: "a".repeat(40),
      platform: "linux/arm64",
      versions: { vscode: VSCODE_VERSION },
      digests: { vsix: "b".repeat(64), cli: "c".repeat(64) },
      selector: [],
      results: [passedCase()],
      directory: artifacts,
      report: "report.json",
      vsix: "escape.vsix",
      cleanup: { status: "clean" },
    })
    expect(validateScreenshots.bind(null, escapedVsix, artifacts)).toThrow("VSIX")
    const logReport = fixtureReport(artifacts, [passedCase()])
    logReport.artifacts.logs.push("chat-matrix.log")
    expect(validateScreenshots.bind(null, logReport, artifacts)).toThrow("missing log")
  })

  test("report matches commit, selector and digests, and cleanup failures fail the run", async () => {
    const artifacts = tempDir("kilo-report-match-")
    const report = fixtureReport(artifacts, [passedCase()])
    const vsixSha = sha256File(join(artifacts, "fixture.vsix"))
    const expected = {
      commit: "a".repeat(40),
      selector: [],
      cliSha: "c".repeat(64),
      vsixSha,
      caseIds: ["BIN-01-neutral"],
    }
    expect(() => assertReportMatchesRun(report, expected)).not.toThrow()
    expect(() => assertReportMatchesRun(report, { ...expected, commit: "d".repeat(40) })).toThrow(SetupError)
    expect(() => assertReportMatchesRun(report, { ...expected, selector: ["BIN-01-neutral"] })).toThrow(SetupError)
    expect(() => assertReportMatchesRun(report, { ...expected, cliSha: "e".repeat(64) })).toThrow(SetupError)
    expect(() => assertReportMatchesRun(report, { ...expected, vsixSha: "f".repeat(64) })).toThrow(SetupError)
    expect(() => assertReportMatchesRun(report, { ...expected, caseIds: ["BIN-01-neutral", "extra"] })).toThrow(
      SetupError,
    )
    const cleanupReport = fixtureReport(artifacts, [passedCase()], {
      status: "failed",
      detail: "container left behind",
    })
    await writeReports({ directory: artifacts, report: cleanupReport })
    expect(verifyReportEvidence.bind(null, cleanupReport, artifacts)).not.toThrow()
    expect(containerExitCode({ report: cleanupReport, containerCode: 0, interrupted: false })).toBe(1)
    expect(exitCode(report, { cleanup: { status: "failed", detail: "container left behind" } })).toBe(1)
    expect(mergeCleanup({ status: "clean" }, { status: "failed", detail: "x" })).toEqual({
      status: "failed",
      detail: "x",
    })
    const blocked = fixtureReport(artifacts, [{ ...passedCase(), result: "blocked" }])
    expect(exitCode(blocked)).toBe(1)
    expect(exitCode(blocked, { allowBlocked: true })).toBe(0)
  })
})

describe("managed policy launch and diagnostics helpers", () => {
  test("launches headless VS Code with isolated profile and CDP loopback arguments", () => {
    const args = launchArgs({
      workspace: "/work/repo",
      userData: "/tmp/user-data",
      extensions: "/tmp/extensions",
      debug: 9333,
      headless: true,
    })
    expect(args[0]).toBe("/work/repo")
    expect(args).toContain("--user-data-dir=/tmp/user-data")
    expect(args).toContain("--extensions-dir=/tmp/extensions")
    expect(args).toContain("--remote-debugging-port=9333")
    expect(args).toContain("--remote-debugging-address=127.0.0.1")
    expect(args).toContain("--disable-workspace-trust")
    expect(args).toContain("--no-sandbox")
    const install = installArgs({ vsix: "/tmp/policy.vsix", extensions: "/tmp/extensions", userData: "/tmp/user-data" })
    expect(install).toContain("--install-extension")
    expect(install).toContain("/tmp/policy.vsix")
    expect(cdpUrl(9333)).toBe("http://127.0.0.1:9333")
  })

  test("formats diagnostics and fallback case outcomes", () => {
    expect(cdpTimeoutFailure({ port: 9333, timeout: 5000, error: new Error("refused") })).toContain("9333")
    expect(cdpTimeoutFailure({ port: 9333, timeout: 5000, error: new Error("refused") })).toContain("refused")
    expect(displayPaths(":99")).toEqual({ lock: "/tmp/.X99-lock", socket: "/tmp/.X11-unix/X99" })
    expect(displayPaths("nope")).toBeUndefined()
    expect(outcomeMessage({ failed: 1, blocked: 0 })).toContain("failed")
    expect(outcomeMessage({ failed: 0, blocked: 1 })).toContain("blocked")
    expect(outcomeMessage({ failed: 0, blocked: 1, allowBlocked: true })).toBeUndefined()
    const rows = [
      { id: "A", title: "A", group: "G" },
      { id: "B", title: "B", group: "G" },
    ]
    const done = finalizeResults({
      rows,
      results: [{ ...passedCase("A"), screenshots: [] }],
      interrupted: false,
      error: new Error("boom"),
    })
    expect(done.map((row) => [row.id, row.result])).toEqual([
      ["A", "passed"],
      ["B", "failed"],
    ])
    const fallback = fallbackResults({ rows, seen: new Set(["A"]), interrupted: true })
    expect(fallback[0]!.result).toBe("not_run")
  })

  test("computes stable file digests", () => {
    const dir = tempDir("kilo-digest-")
    const file = join(dir, "bytes.txt")
    writeFileSync(file, "abc")
    expect(sha256File(file)).toBe(createHash("sha256").update("abc").digest("hex"))
  })
})
