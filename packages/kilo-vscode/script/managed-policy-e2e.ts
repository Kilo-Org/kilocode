import { createHash } from "node:crypto"
import {
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
} from "node:fs"
import { createRequire } from "node:module"
import { basename, dirname, join, resolve } from "node:path"
import { readManagedPolicyReport } from "@kilocode/kilo-e2e/managed-policy/report"
import {
  DockerError,
  ensureDockerImage,
  requireDocker,
  runContainer,
  type DockerTarget,
} from "@kilocode/kilo-e2e/docker"
import { verify } from "./verify-vsix"
import { artifactsRoot, helpText, parseArgs, type Options } from "../tests/managed-policy-e2e/cli"
import { assertOwnership, cleanupMessage, outcomeMessage, verifyFailure } from "../tests/managed-policy-e2e/diagnostics"
import { RunnerError, SetupError } from "../tests/managed-policy-e2e/errors"
import {
  assertDockerHost,
  assertTargetBinary,
  containerEnv,
  containerName,
  containerPlan,
  imageBuildPlan,
  linuxBuildSteps,
  prepareArtifactsRoot,
  resolveTarget,
  VSCODE_COMMIT,
  VSCODE_VERSION,
} from "../tests/managed-policy-e2e/plan"
import {
  assertReportMatchesRun,
  containerExitCode,
  errorExitCode,
  mergeCleanup,
  summaryLines,
  summaryObject,
  withCleanup,
  writeReports,
} from "../tests/managed-policy-e2e/report"
import { formatList, listScenarios, resolveSelection, type Selection } from "../tests/managed-policy-e2e/selection"
import { runNative } from "../tests/managed-policy-e2e/native"

const packageRoot = resolve(import.meta.dir, "..")
const repositoryRoot = resolve(packageRoot, "../..")
const opencodeDir = resolve(repositoryRoot, "packages/opencode")
const dockerDir = join(packageRoot, "tests/managed-policy-e2e/docker")

async function run(
  commandName: string,
  args: string[],
  options: { cwd?: string; env?: Record<string, string> } = {},
): Promise<number> {
  const child = Bun.spawn([commandName, ...args], {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdout: "inherit",
    stderr: "inherit",
    stdin: "inherit",
  })
  return await child.exited
}

async function capture(commandName: string, args: string[], cwd?: string): Promise<string> {
  const child = Bun.spawn([commandName, ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  const [exit, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  if (exit !== 0) {
    throw new SetupError(`${commandName} ${args.join(" ")} exited ${exit}${stderr ? `: ${stderr.trim()}` : ""}`)
  }
  return stdout
}

function sha256File(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex")
}

function assertStagedBinary(binary: string, target: DockerTarget): void {
  const fd = (() => {
    try {
      return openSync(binary, "r")
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new SetupError(
        `Cannot read staged CLI binary at ${binary}: ${detail}; rerun without --no-build to rebuild it`,
      )
    }
  })()
  try {
    const buffer = Buffer.alloc(64)
    const bytes = buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, 0))
    assertTargetBinary(bytes, target)
  } finally {
    closeSync(fd)
  }
}

function copyRuntimePackage(name: string, fromDir: string, targetDir: string): void {
  const require = createRequire(join(fromDir, "package.json"))
  const file = require.resolve
    .paths(name)
    ?.map((path) => join(path, name, "package.json"))
    .find((candidate) => existsSync(candidate))
  if (!file) throw new SetupError(`Could not locate runtime package ${name}`)
  const root = realpathSync(dirname(file))
  const pkg = JSON.parse(readFileSync(file, "utf8")) as { dependencies?: Record<string, string> }
  const target = join(targetDir, name)
  rmSync(target, { recursive: true, force: true })
  cpSync(root, target, {
    recursive: true,
    dereference: true,
    filter: (source) => {
      const base = basename(source)
      if (base === "node_modules") return false
      if (/\.d\.[cm]?ts$|\.map$/.test(base)) return false
      return true
    },
  })
  for (const dep of Object.keys(pkg.dependencies ?? {})) copyRuntimePackage(dep, root, join(target, "node_modules"))
}

async function bundleDriver(dir: string): Promise<void> {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const result = await Bun.build({
    entrypoints: [
      join(packageRoot, "tests/managed-policy-e2e/driver.ts"),
      join(packageRoot, "tests/managed-policy-e2e/seed-needs-organization.ts"),
      join(repositoryRoot, "packages/opencode/test/fixture/mcp-lifecycle-stdio.ts"),
    ],
    outdir: dir,
    target: "bun",
    format: "esm",
    naming: "[name].[ext]",
    external: ["playwright-core"],
  })
  if (!result.success) {
    const detail = result.logs.map((log) => String(log)).join("\n")
    throw new SetupError(`Failed to bundle container driver${detail ? `:\n${detail}` : ""}`)
  }
  for (const file of ["driver.js", "seed-needs-organization.js", "mcp-lifecycle-stdio.js"]) {
    if (!existsSync(join(dir, file))) throw new SetupError(`Bundled driver is missing ${file}`)
  }
  const modules = join(dir, "node_modules")
  copyRuntimePackage("playwright-core", packageRoot, modules)
  copyRuntimePackage("chromium-bidi", packageRoot, modules)
  if (!existsSync(join(modules, "playwright-core", "package.json"))) {
    throw new SetupError("Bundled driver is missing playwright-core")
  }
}

async function runDocker(input: { options: Options; selection: Selection; outputRoot: string }): Promise<number> {
  const { options, selection, outputRoot } = input
  const target = resolveTarget(options.platform)
  assertDockerHost()
  const probe = await requireDocker()
  const artifacts = prepareArtifactsRoot(outputRoot)
  const vsix = join(artifacts, "kilo-code-managed-policy.vsix")
  const binDir = join(packageRoot, "bin")
  const binary = join(binDir, "kilo")
  const entry = "extension/bin/kilo"
  const reuse = options.noBuild
  if (!reuse) {
    for (const step of linuxBuildSteps({ target, opencodeDir, vscodeDir: packageRoot, vsix })) {
      console.log(`[policy-e2e] ${step.name}`)
      const exit = await run(step.command, step.args, { cwd: step.cwd, env: step.env })
      if (exit !== 0) throw new SetupError(`${step.name} exited ${exit}`)
    }
  }
  if (!existsSync(vsix)) {
    throw new SetupError(
      `Packaged VSIX not found at ${vsix}${reuse ? "; rerun without --no-build to build it" : "; the build did not produce it"}`,
    )
  }
  if (!existsSync(binary)) {
    throw new SetupError(
      `Staged CLI binary not found at ${binary}${reuse ? "; rerun without --no-build to build it" : "; the build did not produce it"}`,
    )
  }
  assertStagedBinary(binary, target)
  const cliSha = await verify({ file: vsix, binary, entry }).catch((error: unknown) => {
    throw new SetupError(verifyFailure(vsix, error))
  })
  const vsixSha = sha256File(vsix)
  console.log(`[policy-e2e] verified VSIX and ${target.target} CLI digest ${cliSha}`)

  const driverDir = join(artifacts, "driver")
  await bundleDriver(driverDir)
  const commit = (await capture("git", ["rev-parse", "HEAD"], repositoryRoot)).trim()
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new SetupError(`Could not resolve HEAD commit: ${commit}`)

  const image = imageBuildPlan({ target, dockerDir })
  const built = await ensureDockerImage(image).catch((error: unknown) => {
    if (error instanceof DockerError && error.code === "build") {
      throw new SetupError(
        `${error.message}. The image downloads pinned VS Code ${VSCODE_VERSION} (${VSCODE_COMMIT}) and verifies its SHA-256; check network or proxy access, or remove the cached image with \`docker rmi ${image.image}\` and retry.`,
      )
    }
    throw error
  })
  console.log(`[policy-e2e] docker image ${built.image}${built.built ? " built" : " cached"}`)

  const name = containerName(`${process.pid}-${Date.now().toString(36)}`)
  const env = containerEnv({
    target,
    hostArtifacts: artifacts,
    vsix,
    cliSha,
    vsixSha,
    commit,
    selectors: selection.tokens,
    allowBlocked: options.allowBlocked,
  })
  const reportFile = join(artifacts, "report.json")
  const resultsFile = join(artifacts, "results.json")
  rmSync(reportFile, { force: true })
  rmSync(resultsFile, { force: true })
  const result = await runContainer(
    containerPlan({
      target,
      artifacts,
      binDir,
      name,
      env,
      securityOptions: probe.securityOptions,
      uid: process.getuid?.(),
      gid: process.getgid?.(),
    }),
  )

  if (!existsSync(reportFile)) {
    console.error(
      result.interrupted
        ? `[policy-e2e] container interrupted before writing report.json (cleanup: ${result.cleanup.status}); inspect diagnostics above and artifacts at ${artifacts}`
        : `[policy-e2e] container exited ${result.code} without writing report.json (cleanup: ${result.cleanup.status}); inspect diagnostics above and artifacts at ${artifacts}`,
    )
    return containerExitCode({
      containerCode: result.code,
      interrupted: result.interrupted,
      allowBlocked: options.allowBlocked,
    })
  }
  assertOwnership([artifacts, reportFile, resultsFile])
  const missingResults = !existsSync(resultsFile)
  if (missingResults) {
    if (result.interrupted || result.code !== 0) {
      console.error("[policy-e2e] container report is missing results.json; regenerating from report.json")
    } else {
      throw new SetupError(`Container wrote report.json but not results.json; inspect ${artifacts}`)
    }
  }
  const stored = await readManagedPolicyReport(reportFile)
  assertReportMatchesRun(stored, { commit, selector: selection.tokens, cliSha, vsixSha })
  assertOwnership([...stored.artifacts.screenshots, ...stored.artifacts.logs])
  const merged = mergeCleanup(stored.cleanup, result.cleanup)
  const report =
    merged.status === stored.cleanup.status && merged.detail === stored.cleanup.detail
      ? stored
      : withCleanup(stored, merged)
  if (report !== stored || missingResults) await writeReports({ directory: artifacts, report })
  const paths = { report: reportFile, results: resultsFile }
  for (const line of summaryLines(report, paths)) console.log(line)
  console.log(JSON.stringify(summaryObject(report, paths)))
  const outcome = outcomeMessage({
    failed: report.counts.failed,
    blocked: report.counts.blocked,
    allowBlocked: options.allowBlocked,
  })
  if (outcome) console.error(outcome)
  const cleanupError = cleanupMessage(report.cleanup)
  if (cleanupError) console.error(cleanupError)
  return containerExitCode({
    report,
    containerCode: result.code,
    interrupted: result.interrupted,
    allowBlocked: options.allowBlocked,
  })
}

async function main(argv: string[]): Promise<number> {
  const options = parseArgs(argv)
  if (options.help) {
    console.log(helpText())
    return 0
  }
  if (options.list) {
    console.log(formatList(listScenarios(options.selectors)))
    return 0
  }
  const selection = resolveSelection(options.selectors)
  const outputRoot = artifactsRoot(options)
  if (options.native) {
    return await runNative({ options, selection, outputRoot, packageRoot, repositoryRoot })
  }
  return await runDocker({ options, selection, outputRoot })
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code
  })
  .catch((error) => {
    console.error(`[policy-e2e] ${error instanceof Error ? error.message : String(error)}`)
    if (error instanceof RunnerError && error.kind === "usage") console.error("Run with --help for usage.")
    process.exitCode = errorExitCode(error)
  })
