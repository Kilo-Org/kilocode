import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  MANAGED_POLICY_EXIT_CODES,
  readManagedPolicyReport,
  validateManagedPolicyManifest,
} from "@kilocode/kilo-e2e/managed-policy"
import { artifactsRoot, parseArgs, helpText } from "../test/managed-policy-e2e/cli"
import {
  assertReportMatchesRun,
  containerExitCode,
  errorExitCode,
  mergeCleanup,
  summaryLines,
  withCleanup,
} from "../test/managed-policy-e2e/report"
import { DockerError, ensureDockerImage, requireDocker, runContainer } from "../test/managed-policy-e2e/docker"
import { SetupError, UsageError } from "../test/managed-policy-e2e/errors"
import { sha256File, verifyReportEvidence } from "../test/managed-policy-e2e/evidence"
import { command } from "../test/managed-policy-e2e/helpers"
import {
  assertDockerHost,
  assertTargetBinary,
  builtCliBinary,
  builtVsix,
  containerEnv,
  containerName,
  containerPlan,
  imageBuildPlan,
  linuxBuildSteps,
  prepareArtifactsRoot,
  resolveTarget,
  type BuildStep,
} from "../test/managed-policy-e2e/plan"
import { formatList, listScenarios, resolveSelection } from "../test/managed-policy-e2e/selection"
import { verify } from "../test/managed-policy-e2e/verify-vsix"

async function loadManifest() {
  const path = fileURLToPath(new URL("../../kilo-e2e/manifest/managed-policy.v1.json", import.meta.url))
  if (!existsSync(path)) throw new SetupError(`Manifest file is missing: ${path}`)
  return validateManagedPolicyManifest(await Bun.file(path).json())
}

async function git(args: string[], cwd: string) {
  const result = await command("git", args, { cwd, allowFailure: true })
  if (result.exit !== 0) return undefined
  return result.stdout.trim()
}

async function repository() {
  const root = await git(["rev-parse", "--show-toplevel"], process.cwd())
  if (!root) throw new SetupError("The managed policy E2E runner must be run from the kilocode git worktree")
  const commit = await git(["rev-parse", "--verify", "HEAD"], root)
  if (!commit || !/^[0-9a-f]{40}$/.test(commit)) throw new SetupError("Could not resolve the current git commit")
  return { root, commit }
}

async function runBuildStep(step: BuildStep) {
  console.log(`[policy-e2e] build ${step.name}: ${step.command} ${step.args.join(" ")}`)
  const result = await command(step.command, step.args, {
    cwd: step.cwd,
    env: { ...process.env, ...step.env },
    allowFailure: true,
  })
  if (result.stdout.trim()) console.log(result.stdout.trim())
  if (result.stderr.trim()) console.error(result.stderr.trim())
  if (result.exit !== 0) {
    throw new SetupError(`Build step ${step.name} failed with exit ${result.exit} in ${step.cwd}`)
  }
}

async function bundleEntrypoint(input: { entry: string; output: string }) {
  const result = await Bun.build({
    entrypoints: [input.entry],
    outdir: dirname(input.output),
    naming: "[name].[ext]",
    target: "bun",
    format: "esm",
    external: ["playwright-core"],
  })
  if (!result.success) {
    throw new SetupError(`Bundling ${basename(input.entry)} failed: ${result.logs.map(String).join("\n")}`)
  }
  if (!existsSync(input.output)) {
    throw new SetupError(`Bundling ${basename(input.entry)} did not produce ${input.output}`)
  }
}

function playwrightSource() {
  const require = createRequire(import.meta.url)
  return dirname(require.resolve("playwright-core/package.json"))
}

function prepareDriver(input: { artifacts: string; repoRoot: string }) {
  const driverDir = join(input.artifacts, "driver")
  rmSync(driverDir, { recursive: true, force: true })
  mkdirSync(join(driverDir, "node_modules"), { recursive: true })
  cpSync(playwrightSource(), join(driverDir, "node_modules", "playwright-core"), { recursive: true })
  return driverDir
}

async function buildDriver(input: { artifacts: string; repoRoot: string }) {
  const driverDir = prepareDriver(input)
  await bundleEntrypoint({
    entry: join(input.repoRoot, "packages/kilo-vscode/test/managed-policy-e2e/driver.ts"),
    output: join(driverDir, "driver.js"),
  })
  await bundleEntrypoint({
    entry: join(input.repoRoot, "packages/kilo-e2e/src/managed-policy/fixture/mcp-lifecycle-stdio.ts"),
    output: join(driverDir, "mcp-lifecycle-stdio.js"),
  })
  copyFileSync(
    join(input.repoRoot, "packages/kilo-e2e/manifest/managed-policy.v1.json"),
    join(driverDir, "managed-policy.v1.json"),
  )
  return driverDir
}

async function prepareArtifacts(options: ReturnType<typeof parseArgs>) {
  const repo = await repository()
  const target = resolveTarget(options.platform)
  const artifacts = prepareArtifactsRoot(artifactsRoot(options))
  const vscodeDir = join(repo.root, "packages", "kilo-vscode")
  const cliDir = join(repo.root, "packages", "kilo-cli")
  const dockerDir = join(vscodeDir, "test", "managed-policy-e2e", "docker")
  if (!options.noBuild) {
    for (const step of linuxBuildSteps({ target, cliDir, vscodeDir })) await runBuildStep(step)
  }
  const cli = builtCliBinary(cliDir, target)
  if (!existsSync(cli)) {
    throw new SetupError(`Missing staged CLI binary ${cli}. Rebuild without --no-build.`)
  }
  const built = builtVsix(vscodeDir, target)
  if (!existsSync(built)) {
    throw new SetupError(`Missing packaged VSIX ${built}. Rebuild without --no-build.`)
  }
  const vsix = join(artifacts, `kilo-vscode-${target.target}.vsix`)
  if (resolve(built) !== resolve(vsix)) copyFileSync(built, vsix)
  assertTargetBinary(readFileSync(cli), target)
  try {
    await verify({ file: vsix, binary: cli, entry: "extension/bin/kilo2" })
  } catch (error) {
    throw new SetupError(error instanceof Error ? error.message : String(error))
  }
  return {
    repo,
    target,
    artifacts,
    dockerDir,
    vsix,
    vsixSha: sha256File(vsix),
    cliSha: sha256File(cli),
  }
}

async function listMode(options: ReturnType<typeof parseArgs>) {
  const manifest = await loadManifest()
  console.log(formatList(listScenarios(manifest, options.selectors)))
  return MANAGED_POLICY_EXIT_CODES.passed
}

async function runMode(options: ReturnType<typeof parseArgs>) {
  assertDockerHost()
  const manifest = await loadManifest()
  const selection = resolveSelection(manifest, options.selectors)
  const prepared = await prepareArtifacts(options)
  await buildDriver({ artifacts: prepared.artifacts, repoRoot: prepared.repo.root })
  const docker = await requireDocker()
  const image = imageBuildPlan({ target: prepared.target, dockerDir: prepared.dockerDir })
  await ensureDockerImage(image)
  const name = containerName(`${prepared.repo.commit.slice(0, 8)}-${crypto.randomUUID().slice(0, 8)}`)
  console.log(`[policy-e2e] run ${selection.rows.length} scenario(s) in ${name}`)
  const env = containerEnv({
    target: prepared.target,
    hostArtifacts: prepared.artifacts,
    vsix: prepared.vsix,
    cliSha: prepared.cliSha,
    vsixSha: prepared.vsixSha,
    commit: prepared.repo.commit,
    selectors: selection.tokens,
    allowBlocked: options.allowBlocked,
  })
  const reportPath = join(prepared.artifacts, "report.json")
  rmSync(reportPath, { force: true })
  rmSync(join(prepared.artifacts, "results.json"), { force: true })
  const result = await runContainer(
    containerPlan({
      target: prepared.target,
      artifacts: prepared.artifacts,
      name,
      env,
      image: image.image,
      securityOptions: docker.securityOptions,
      uid: process.getuid?.(),
      gid: process.getgid?.(),
    }),
  )
  if (result.interrupted) {
    console.error("[policy-e2e] interrupted")
    if (result.cleanup.status !== "clean") {
      console.error(`[policy-e2e] cleanup ${result.cleanup.status}: ${result.cleanup.detail ?? "(no detail)"}`)
    }
    return MANAGED_POLICY_EXIT_CODES.interrupted
  }
  if (!existsSync(reportPath)) {
    throw new SetupError(
      `Container exited ${result.code} without writing report.json. Check the container output above and the artifacts in ${prepared.artifacts}.`,
    )
  }
  const report = await readManagedPolicyReport(reportPath)
  assertReportMatchesRun(report, {
    commit: prepared.repo.commit,
    selector: selection.tokens,
    cliSha: prepared.cliSha,
    vsixSha: prepared.vsixSha,
    caseIds: selection.rows.map((row) => row.id),
  })
  const merged = withCleanup(report, mergeCleanup(report.cleanup, result.cleanup))
  verifyReportEvidence(merged, prepared.artifacts)
  writeFileSync(reportPath, JSON.stringify(merged, null, 2) + "\n")
  for (const line of summaryLines(merged, { report: reportPath })) console.log(line)
  return containerExitCode({
    report: merged,
    containerCode: result.code,
    interrupted: false,
    allowBlocked: options.allowBlocked,
  })
}

async function main(argv: readonly string[]): Promise<number> {
  const options = parseArgs(argv, process.env)
  if (options.help) {
    console.log(helpText())
    return MANAGED_POLICY_EXIT_CODES.passed
  }
  if (options.list) return await listMode(options)
  return await runMode(options)
}

if (import.meta.main) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      if (error instanceof UsageError) {
        console.error(`Managed policy E2E: ${message}\n\n${helpText()}`)
      } else if (error instanceof SetupError || error instanceof DockerError) {
        console.error(`Managed policy E2E: ${message}`)
      } else {
        console.error(error instanceof Error ? (error.stack ?? message) : message)
      }
      process.exitCode = errorExitCode(error)
    })
}

export { main, buildDriver, prepareArtifacts, listMode, runMode }
