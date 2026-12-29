import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { downloadAndUnzipVSCode, resolveCliArgsFromVSCodeExecutablePath } from "@vscode/test-electron"
import { verify } from "../../script/verify-vsix"
import type { Options } from "./cli"
import { cleanupMessage, finalizeResults, outcomeMessage, verifyFailure } from "./diagnostics"
import { SetupError } from "./errors"
import { installArgs } from "./launch"
import { prepareArtifactsRoot } from "./plan"
import {
  buildReport,
  errorExitCode,
  exitCode,
  summaryLines,
  summaryObject,
  writeReports,
  type CaseResult,
} from "./report"
import { listScenarios, type Selection } from "./selection"
import { command, runSelection } from "./suite"

function hostEnv(extra?: Record<string, string>): Record<string, string | undefined> {
  return { ...process.env, ...extra, KILO_LOCAL_BIN_TARGET: undefined }
}

function digestFile(file: string, algorithm: "sha256" = "sha256") {
  return createHash(algorithm).update(readFileSync(file)).digest("hex")
}

export async function runNative(input: {
  options: Options
  selection: Selection
  outputRoot: string
  packageRoot: string
  repositoryRoot: string
}): Promise<number> {
  const { options, selection, packageRoot, repositoryRoot } = input
  const outputRoot = prepareArtifactsRoot(input.outputRoot)
  const vsix = join(outputRoot, "kilo-code-managed-policy.vsix")
  const binName = process.platform === "win32" ? "kilo.exe" : "kilo"
  const binary = join(packageRoot, "bin", binName)
  const entry = `extension/bin/${binName}`
  const reuse = options.noBuild
  if (!reuse) {
    console.log("[policy-e2e] build bundled Core and extension")
    await command("bun", ["script/local-bin.ts", "--force", "--compiled"], {
      cwd: packageRoot,
      env: hostEnv(),
    })
    await command("bun", ["run", "package"], { cwd: packageRoot, env: hostEnv() })
    await command("bunx", ["vsce", "package", "--no-dependencies", "--skip-license", "-o", vsix], {
      cwd: packageRoot,
      env: hostEnv({ npm_config_ignore_scripts: "true" }),
    })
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
  const binaryDigest = await verify({ file: vsix, binary, entry }).catch((error: unknown) => {
    throw new SetupError(verifyFailure(vsix, error))
  })
  const vsixDigest = digestFile(vsix)

  const downloaded = await downloadAndUnzipVSCode("stable")
  const executable = existsSync(downloaded) ? downloaded : join(dirname(downloaded), "Code")
  if (!existsSync(executable)) throw new SetupError(`Downloaded VS Code executable does not exist: ${downloaded}`)
  const cli = resolveCliArgsFromVSCodeExecutablePath(executable)
  const extensions = join(outputRoot, "extensions")
  const installData = join(outputRoot, "install-data")
  mkdirSync(extensions, { recursive: true })
  mkdirSync(installData, { recursive: true })
  const installed = readdirSync(extensions).find((name) => name.startsWith("kilocode.kilo-code-"))
  if (!reuse || !installed) {
    await command(
      cli[0] ?? executable,
      [...cli.slice(1), ...installArgs({ vsix, extensions, userData: installData })],
      { env: hostEnv() },
    )
  }
  console.log("[policy-e2e] packaged extension installed")
  const version = await command(cli[0] ?? executable, [...cli.slice(1), "--version"], { env: hostEnv() })
  const vscodeVersion = version.stdout.trim().split("\n")[0] ?? ""
  const cliVersionResult = await command(binary, ["--version"], { env: hostEnv(), allowFailure: true })
  const cliVersion = cliVersionResult.stdout.trim().split("\n")[0] ?? ""
  const revision = (await command("git", ["rev-parse", "HEAD"], { cwd: repositoryRoot })).stdout.trim()

  const logs: string[] = []
  const screenshots: string[] = []
  const cleanupFailures: string[] = []
  const results: CaseResult[] = []
  let fatal: unknown
  try {
    await runSelection(selection, {
      artifactDir: outputRoot,
      reportDir: outputRoot,
      executable,
      cli: binary,
      extensions,
      seed: {
        command: "bun",
        args: [join(import.meta.dir, "seed-needs-organization.ts")],
        cwd: resolve(packageRoot, "../opencode"),
      },
      logs,
      screenshots,
      cleanupFailures,
      results,
    })
  } catch (error) {
    fatal = error
  }
  if (fatal) {
    finalizeResults({
      rows: listScenarios(selection.tokens),
      results,
      interrupted: false,
      error: fatal,
    })
    console.error(`[policy-e2e] ${fatal instanceof Error ? fatal.message : String(fatal)}`)
  }
  const cleanup = cleanupFailures.length
    ? { status: "failed" as const, detail: cleanupFailures.join("; ") }
    : { status: "clean" as const }
  const versions: Record<string, string> = { vscode: vscodeVersion, bun: Bun.version }
  if (cliVersion) versions.cli = cliVersion
  const report = buildReport({
    commit: revision,
    platform: `${process.platform}-${process.arch}`,
    versions,
    digests: { vsix: vsixDigest, cli: binaryDigest },
    selector: selection.tokens,
    results,
    directory: outputRoot,
    report: join(outputRoot, "report.json"),
    logs,
    screenshots,
    vsix,
    cleanup,
  })
  const paths = await writeReports({ directory: outputRoot, report })
  for (const line of summaryLines(report, paths)) console.log(line)
  console.log(JSON.stringify(summaryObject(report, paths)))
  if (!results.length) console.error("Managed policy E2E ran no scenarios")
  const outcome = outcomeMessage({
    failed: report.counts.failed,
    blocked: report.counts.blocked,
    allowBlocked: options.allowBlocked,
  })
  if (outcome) console.error(outcome)
  const cleanupError = cleanupMessage(report.cleanup)
  if (cleanupError) console.error(cleanupError)
  if (fatal) return errorExitCode(fatal)
  return exitCode(report, { allowBlocked: options.allowBlocked })
}
