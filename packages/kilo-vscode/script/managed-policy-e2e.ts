import {
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
} from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { readManagedPolicyReport } from "@kilocode/kilo-e2e/managed-policy/report"
import {
  DockerError,
  ensureDockerImage,
  imagePlatformMatches,
  inspectDockerImage,
  requireDocker,
  runContainer,
  type DockerCommandRuntime,
  type DockerImageIdentity,
  type DockerTarget,
} from "@kilocode/kilo-e2e/docker"
import { verify, verifyEntry } from "./verify-vsix"
import { artifactsRoot, helpText, parseArgs, type Options } from "../tests/managed-policy-e2e/cli"
import { assertOwnership, cleanupMessage, outcomeMessage, verifyFailure } from "../tests/managed-policy-e2e/diagnostics"
import { RunnerError, SetupError } from "../tests/managed-policy-e2e/errors"
import { sha256Directory, sha256File } from "../tests/managed-policy-e2e/integrity"
import {
  INPUTS_MANIFEST_FILE,
  assertSeparatedRoots,
  loadPackagedInputs,
  preparePackageRoot,
  writeInputsPackage,
  type VerifyEmbedded,
} from "../tests/managed-policy-e2e/inputs"
import {
  CONTAINER_INPUTS,
  assertDockerHost,
  assertTargetBinary,
  containerEnv,
  containerName,
  containerPlan,
  executeContainerPlan,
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
import {
  emptySelection,
  formatList,
  listScenarios,
  resolveSelection,
  type Selection,
} from "../tests/managed-policy-e2e/selection"
import { resolveSessionInteraction, type SessionInteraction } from "../tests/managed-policy-e2e/session"
import { runNative } from "../tests/managed-policy-e2e/native"

const packageRoot = resolve(import.meta.dir, "..")
const repositoryRoot = resolve(packageRoot, "../..")
const opencodeDir = resolve(repositoryRoot, "packages/opencode")
const dockerDir = join(packageRoot, "tests/managed-policy-e2e/docker")
const verifyEmbedded: VerifyEmbedded = (input) => verifyEntry(input)
const active = new Set<Bun.Subprocess>()
const control = { interrupted: false }

function trackedDockerRuntime(): DockerCommandRuntime {
  return {
    async exec(args, options) {
      if (control.interrupted) return { code: 130, stdout: "", stderr: "Interrupted" }
      try {
        if (!options?.capture) {
          const child = Bun.spawn(["docker", ...args], {
            stdin: "ignore",
            stdout: "inherit",
            stderr: "inherit",
          })
          active.add(child)
          try {
            return { code: await child.exited, stdout: "", stderr: "" }
          } finally {
            active.delete(child)
          }
        }
        const child = Bun.spawn(["docker", ...args], {
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        })
        active.add(child)
        try {
          const [code, stdout, stderr] = await Promise.all([
            child.exited,
            new Response(child.stdout).text(),
            new Response(child.stderr).text(),
          ])
          return { code, stdout, stderr }
        } finally {
          active.delete(child)
        }
      } catch (error) {
        return { code: 1, stdout: "", stderr: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}

async function run(
  commandName: string,
  args: string[],
  options: { cwd?: string; env?: Record<string, string> } = {},
): Promise<number> {
  if (control.interrupted) return 130
  const child = Bun.spawn([commandName, ...args], {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdout: "inherit",
    stderr: "inherit",
    stdin: "inherit",
  })
  active.add(child)
  try {
    return await child.exited
  } finally {
    active.delete(child)
  }
}

async function capture(commandName: string, args: string[], cwd?: string): Promise<string> {
  if (control.interrupted) throw new SetupError("Interrupted")
  const child = Bun.spawn([commandName, ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  active.add(child)
  try {
    const [exit, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    if (exit !== 0) {
      throw new SetupError(`${commandName} ${args.join(" ")} exited ${exit}${stderr ? `: ${stderr.trim()}` : ""}`)
    }
    return stdout
  } finally {
    active.delete(child)
  }
}

async function gitCommit(): Promise<string> {
  const commit = (await capture("git", ["rev-parse", "HEAD"], repositoryRoot)).trim()
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new SetupError(`Could not resolve HEAD commit: ${commit}`)
  return commit
}

async function imageIdentity(
  image: string,
  platform: string,
  missing: string,
  runtime?: DockerCommandRuntime,
): Promise<DockerImageIdentity> {
  const identity = await inspectDockerImage(image, runtime)
  if (!identity) throw new SetupError(missing)
  if (!imagePlatformMatches(identity.platform, platform)) {
    throw new SetupError(`Docker image ${image} platform ${identity.platform} does not match expected ${platform}`)
  }
  return identity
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

function ensureImageError(error: unknown, image: string): never {
  if (error instanceof DockerError && error.code === "build") {
    throw new SetupError(
      `${error.message}. The image downloads pinned VS Code ${VSCODE_VERSION} (${VSCODE_COMMIT}) and verifies its SHA-256; check network or proxy access, or remove the cached image with \`docker rmi ${image}\` and retry.`,
    )
  }
  throw error
}

type RunResult = Awaited<ReturnType<typeof runContainer>>

async function settleRun(input: {
  artifacts: string
  options: Options
  result: RunResult
  expected: {
    commit: string
    selector: string[]
    cliSha: string
    vsixSha: string
    driverSha: string
    imageSha: string
    session?: string
  }
}): Promise<number> {
  const { artifacts, options, result, expected } = input
  const reportFile = join(artifacts, "report.json")
  const resultsFile = join(artifacts, "results.json")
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
  assertReportMatchesRun(stored, expected)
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

function clearReports(artifacts: string): void {
  rmSync(join(artifacts, "report.json"), { force: true })
  rmSync(join(artifacts, "results.json"), { force: true })
  rmSync(join(artifacts, "session-events.jsonl"), { force: true })
}

async function runDocker(input: {
  options: Options
  selection: Selection
  session?: SessionInteraction
  outputRoot: string
}): Promise<number> {
  const { options, selection, session, outputRoot } = input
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
  const driverSha = sha256Directory(driverDir)
  const commit = await gitCommit()

  const image = imageBuildPlan({ target, dockerDir })
  const built = await ensureDockerImage(image).catch((error: unknown) => ensureImageError(error, image.image))
  console.log(`[policy-e2e] docker image ${built.image}${built.built ? " built" : " cached"}`)
  const identity = await imageIdentity(
    image.image,
    target.platform,
    `Docker image ${image.image} is not available after ensure.`,
  )

  const name = containerName(`${process.pid}-${Date.now().toString(36)}`)
  const env = containerEnv({
    target,
    hostArtifacts: artifacts,
    vsix,
    cliSha,
    vsixSha,
    driverSha,
    imageSha: identity.digest,
    commit,
    selectors: selection.tokens,
    allowBlocked: options.allowBlocked,
    session: session?.id,
  })
  clearReports(artifacts)
  const result = await runContainer(
    containerPlan({
      target,
      image: `sha256:${identity.digest}`,
      artifacts,
      binDir,
      name,
      env,
      securityOptions: probe.securityOptions,
      uid: process.getuid?.(),
      gid: process.getgid?.(),
    }),
  )
  return await settleRun({
    artifacts,
    options,
    result,
    expected: {
      commit,
      selector: selection.tokens,
      cliSha,
      vsixSha,
      driverSha,
      imageSha: identity.digest,
      session: session?.id,
    },
  })
}

async function runPackage(input: { options: Options; packageDir: string }): Promise<number> {
  const target = resolveTarget(input.options.platform)
  assertDockerHost()
  const runtime = trackedDockerRuntime()
  await requireDocker(runtime)
  const output = preparePackageRoot(input.packageDir)
  const stage = mkdtempSync(join(tmpdir(), "kilo-vscode-policy-package-"))
  control.interrupted = false
  const onSignal = () => {
    if (control.interrupted) return
    control.interrupted = true
    for (const child of active) child.kill("SIGTERM")
  }
  process.once("SIGINT", onSignal)
  process.once("SIGTERM", onSignal)
  try {
    const vsix = join(stage, "kilo-code-managed-policy.vsix")
    const binDir = join(packageRoot, "bin")
    const binary = join(binDir, "kilo")
    const entry = "extension/bin/kilo"
    for (const step of linuxBuildSteps({ target, opencodeDir, vscodeDir: packageRoot, vsix })) {
      if (control.interrupted) return 130
      console.log(`[policy-e2e] ${step.name}`)
      const exit = await run(step.command, step.args, { cwd: step.cwd, env: step.env })
      if (control.interrupted) return 130
      if (exit !== 0) throw new SetupError(`${step.name} exited ${exit}`)
    }
    if (control.interrupted) return 130
    if (!existsSync(vsix)) throw new SetupError(`Packaged VSIX was not produced at ${vsix}`)
    if (!existsSync(binary)) throw new SetupError(`Staged CLI binary was not produced at ${binary}`)
    assertStagedBinary(binary, target)
    const cliSha = await verify({ file: vsix, binary, entry }).catch((error: unknown) => {
      if (control.interrupted) return undefined
      throw new SetupError(verifyFailure(vsix, error))
    })
    if (control.interrupted || !cliSha) return 130
    console.log(`[policy-e2e] verified VSIX and ${target.target} CLI digest ${cliSha}`)
    const driverDir = join(stage, "driver")
    await bundleDriver(driverDir)
    if (control.interrupted) return 130
    const image = imageBuildPlan({ target, dockerDir })
    const built = await ensureDockerImage(image, runtime).catch((error: unknown) => {
      if (control.interrupted) return undefined
      return ensureImageError(error, image.image)
    })
    if (control.interrupted || !built) return 130
    console.log(`[policy-e2e] docker image ${built.image}${built.built ? " built" : " cached"}`)
    const identity = await imageIdentity(
      image.image,
      target.platform,
      `Docker image ${image.image} is not available after ensure.`,
      runtime,
    ).catch((error: unknown) => {
      if (control.interrupted) return undefined
      throw error
    })
    if (control.interrupted || !identity) return 130
    const commit = await gitCommit().catch((error: unknown) => {
      if (control.interrupted) return undefined
      throw error
    })
    if (control.interrupted || !commit) return 130
    const packaged = await writeInputsPackage({
      dir: output,
      vsix,
      cli: binary,
      driver: driverDir,
      commit,
      target,
      image: { ref: image.image, platform: target.platform, digest: identity.digest },
      verifyEmbedded,
    }).catch((error: unknown) => {
      if (control.interrupted) return undefined
      throw error
    })
    if (control.interrupted || !packaged) return 130
    console.log(`[policy-e2e] packaged inputs: ${packaged.root}`)
    console.log(`[policy-e2e] manifest: ${join(packaged.root, INPUTS_MANIFEST_FILE)}`)
    console.log(`[policy-e2e] target: ${packaged.target.platform}`)
    for (const [key, value] of Object.entries(packaged.digests)) {
      console.log(`[policy-e2e] digest ${key}: ${value}`)
    }
    console.log(
      JSON.stringify({
        package: packaged.root,
        manifest: join(packaged.root, INPUTS_MANIFEST_FILE),
        target: packaged.manifest.target,
        digests: packaged.digests,
      }),
    )
    if (control.interrupted) return 130
    return 0
  } finally {
    process.off("SIGINT", onSignal)
    process.off("SIGTERM", onSignal)
    rmSync(stage, { recursive: true, force: true })
  }
}

async function runDockerExecute(input: {
  options: Options
  selection: Selection
  session?: SessionInteraction
  inputsDir: string
  outputRoot: string
}): Promise<number> {
  const { options, selection, session, inputsDir, outputRoot } = input
  const inputs = await loadPackagedInputs({ dir: inputsDir, verifyEmbedded })
  if (options.platform !== undefined) {
    const requested = resolveTarget(options.platform)
    if (requested.platform !== inputs.manifest.target.platform) {
      throw new SetupError(
        `Packaged inputs target ${inputs.manifest.target.platform} does not match requested platform ${requested.platform}`,
      )
    }
  }
  assertSeparatedRoots(inputs.root, outputRoot)
  assertDockerHost()
  const artifacts = prepareArtifactsRoot(outputRoot)
  assertSeparatedRoots(inputs.root, artifacts)
  const probe = await requireDocker()
  const identity = await imageIdentity(
    inputs.manifest.image.ref,
    inputs.manifest.image.platform,
    `Docker image ${inputs.manifest.image.ref} is not available; --execute never builds images`,
  )
  if (identity.digest !== inputs.digests.image) {
    throw new SetupError(
      `Docker image digest ${identity.digest} does not match packaged image digest ${inputs.digests.image}`,
    )
  }
  const name = containerName(`${process.pid}-${Date.now().toString(36)}`)
  const driverDir = `${CONTAINER_INPUTS}/${inputs.manifest.files.driver}`
  const env = containerEnv({
    target: inputs.target,
    hostArtifacts: artifacts,
    vsix: inputs.vsix,
    containerVsix: `${CONTAINER_INPUTS}/${inputs.manifest.files.vsix}`,
    hostVsix: inputs.vsix,
    cli: `${CONTAINER_INPUTS}/${inputs.manifest.files.cli}`,
    driverDir,
    cliSha: inputs.digests.embeddedCli,
    vsixSha: inputs.digests.vsix,
    driverSha: inputs.digests.driver,
    imageSha: inputs.digests.image,
    commit: inputs.manifest.commit,
    selectors: selection.tokens,
    allowBlocked: options.allowBlocked,
    session: session?.id,
  })
  clearReports(artifacts)
  const result = await runContainer(
    executeContainerPlan({
      target: inputs.target,
      image: `sha256:${identity.digest}`,
      inputs: inputs.root,
      artifacts,
      name,
      driverEntry: `${driverDir}/driver.js`,
      env,
      securityOptions: probe.securityOptions,
      uid: process.getuid?.(),
      gid: process.getgid?.(),
    }),
  )
  return await settleRun({
    artifacts,
    options,
    result,
    expected: {
      commit: inputs.manifest.commit,
      selector: selection.tokens,
      cliSha: inputs.digests.embeddedCli,
      vsixSha: inputs.digests.vsix,
      driverSha: inputs.digests.driver,
      imageSha: inputs.digests.image,
      session: session?.id,
    },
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
  if (options.packageDir !== undefined) {
    return await runPackage({ options, packageDir: resolve(options.packageDir) })
  }
  const session = options.session ? resolveSessionInteraction(options.session) : undefined
  const selection = session ? emptySelection() : resolveSelection(options.selectors)
  const outputRoot = artifactsRoot(options)
  if (options.executeDir !== undefined) {
    return await runDockerExecute({
      options,
      selection,
      session,
      inputsDir: resolve(options.executeDir),
      outputRoot,
    })
  }
  if (options.native) {
    return await runNative({ options, selection, outputRoot, packageRoot, repositoryRoot })
  }
  return await runDocker({ options, selection, session, outputRoot })
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code
  })
  .catch((error) => {
    if (control.interrupted) {
      process.exitCode = 130
      return
    }
    console.error(`[policy-e2e] ${error instanceof Error ? error.message : String(error)}`)
    if (error instanceof RunnerError && error.kind === "usage") console.error("Run with --help for usage.")
    process.exitCode = errorExitCode(error)
  })
