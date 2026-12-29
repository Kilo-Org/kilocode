import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { parseSelector } from "@kilocode/kilo-e2e/managed-policy/selector"
import {
  cleanupMessage,
  displayPaths,
  finalizeResults,
  outcomeMessage,
  processExitFailure,
  staleDisplayFailure,
} from "./diagnostics"
import { SetupError } from "./errors"
import { assertDriverBundle, sha256File } from "./integrity"
import { installArgs } from "./launch"
import {
  buildReport,
  errorExitCode,
  exitCode,
  summaryLines,
  summaryObject,
  writeReports,
  type CaseResult,
} from "./report"
import { emptySelection, listScenarios, resolveSelection } from "./selection"
import { resolveSessionInteraction } from "./session"
import { command, runSelection, runSessionInteraction, type Runtime } from "./suite"

const controller = new AbortController()
const state = { interrupted: false }

function onSignal() {
  state.interrupted = true
  controller.abort()
}

process.on("SIGINT", onSignal)
process.on("SIGTERM", onSignal)

function env(name: string): string {
  const value = process.env[name]
  if (!value) throw new SetupError(`Missing container environment variable ${name}`)
  return value
}

async function stopProcess(proc: Bun.Subprocess | undefined, name: string, failures: string[]) {
  if (!proc) return
  let exited = false
  const done = proc.exited.then(() => {
    exited = true
  })
  try {
    if (!exited) {
      proc.kill("SIGTERM")
      await Promise.race([done, Bun.sleep(3_000)])
      if (!exited) {
        proc.kill("SIGKILL")
        await Promise.race([done, Bun.sleep(2_000)])
      }
    }
    if (!exited) failures.push(`${name} process did not exit`)
  } catch (error) {
    failures.push(`${name} cleanup failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function startDisplay(display: string, failures: string[]) {
  const paths = displayPaths(display)
  if (paths && (existsSync(paths.lock) || existsSync(paths.socket))) {
    throw new SetupError(staleDisplayFailure({ display, ...paths }))
  }
  let xvfb: Bun.Subprocess | undefined
  let openbox: Bun.Subprocess | undefined
  try {
    xvfb = Bun.spawn(["Xvfb", display, "-screen", "0", "1440x900x24", "-nolisten", "tcp", "-ac"], {
      stdout: "ignore",
      stderr: "pipe",
    })
    const xvfbOutput = new Response(xvfb.stderr).text().catch(() => "")
    let xvfbExited = false
    void xvfb.exited.then(() => {
      xvfbExited = true
    })
    const deadline = Date.now() + 15_000
    let ready = false
    while (Date.now() < deadline) {
      if (state.interrupted) throw new Error("Interrupted")
      if (xvfbExited) {
        const output = await Promise.race([xvfbOutput, Bun.sleep(500).then(() => "")])
        throw new SetupError(
          processExitFailure({
            name: "Xvfb",
            detail: `display ${display} was ready`,
            code: xvfb.exitCode,
            output,
          }),
        )
      }
      const probe = await command("xdpyinfo", ["-display", display], { allowFailure: true })
      if (probe.exit === 0) {
        ready = true
        break
      }
      await Bun.sleep(200)
    }
    if (!ready) {
      const output = await Promise.race([xvfbOutput, Bun.sleep(500).then(() => "")])
      throw new SetupError(
        processExitFailure({
          name: "Xvfb",
          detail: `serving display ${display}`,
          code: xvfb.exitCode,
          output,
        }),
      )
    }
    openbox = Bun.spawn(["openbox"], {
      env: { ...process.env, DISPLAY: display },
      stdout: "ignore",
      stderr: "pipe",
    })
    const boxOutput = new Response(openbox.stderr).text().catch(() => "")
    const status = await Promise.race([openbox.exited.then(() => "exited"), Bun.sleep(400).then(() => "running")])
    if (status === "exited") {
      const output = await Promise.race([boxOutput, Bun.sleep(500).then(() => "")])
      throw new SetupError(
        processExitFailure({
          name: "Openbox",
          detail: `managing display ${display}`,
          code: openbox.exitCode,
          output,
        }),
      )
    }
    const box = openbox
    const screen = xvfb
    return {
      async stop() {
        await stopProcess(box, "Openbox", failures)
        await stopProcess(screen, "Xvfb", failures)
      },
    }
  } catch (error) {
    await stopProcess(openbox, "Openbox", failures)
    await stopProcess(xvfb, "Xvfb", failures)
    throw error
  }
}

async function main(): Promise<number> {
  const artifactsDir = process.env.KILO_E2E_ARTIFACTS || "/artifacts"
  const hostArtifacts = env("KILO_E2E_HOST_ARTIFACTS")
  const hostVsix = process.env.KILO_E2E_HOST_VSIX || join(hostArtifacts, basename(env("KILO_E2E_VSIX")))
  const vsix = env("KILO_E2E_VSIX")
  const cli = env("KILO_E2E_CLI")
  const seed = env("KILO_E2E_SEED")
  const driverDir = env("KILO_E2E_DRIVER_DIR")
  const expectedCliSha = env("KILO_E2E_EXPECTED_CLI_SHA")
  const expectedVsixSha = env("KILO_E2E_EXPECTED_VSIX_SHA")
  const expectedDriverSha = env("KILO_E2E_EXPECTED_DRIVER_SHA")
  const expectedImageSha = env("KILO_E2E_EXPECTED_IMAGE_SHA")
  const expectedVscodeVersion = env("KILO_E2E_EXPECTED_VSCODE_VERSION")
  const expectedVscodeCommit = env("KILO_E2E_EXPECTED_VSCODE_COMMIT")
  const expectedVscodeSha = env("KILO_E2E_EXPECTED_VSCODE_SHA")
  const commit = env("KILO_E2E_COMMIT")
  const allowBlocked = process.env.KILO_E2E_ALLOW_BLOCKED === "1"
  const platform = process.env.KILO_E2E_TARGET || `${process.platform}-${process.arch}`
  const executable = process.env.KILO_E2E_VSCODE_BIN || "/opt/vscode/code"
  const vscodeCli = process.env.KILO_E2E_VSCODE_CLI || "/opt/vscode/bin/code"
  const display = process.env.DISPLAY || ":99"
  const selectors = (() => {
    const raw = process.env.KILO_E2E_SELECTORS?.trim()
    if (!raw) return []
    try {
      return parseSelector(raw)
    } catch (error) {
      throw new SetupError(error instanceof Error ? error.message : String(error))
    }
  })()
  const sessionId = process.env.KILO_E2E_SESSION?.trim()
  const session = sessionId ? resolveSessionInteraction(sessionId) : undefined
  if (session && selectors.length) throw new SetupError("Session interaction cannot be combined with selectors")
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new SetupError(`Invalid commit provenance: ${commit}`)
  for (const [label, value] of [
    ["CLI", expectedCliSha],
    ["VSIX", expectedVsixSha],
    ["driver", expectedDriverSha],
    ["image", expectedImageSha],
  ] as const) {
    if (!/^[0-9a-f]{64}$/.test(value)) throw new SetupError(`Invalid expected ${label} digest: ${value}`)
  }
  const selection = session ? emptySelection() : resolveSelection(selectors)

  for (const [label, path] of [
    ["VS Code executable", executable],
    ["VS Code CLI", vscodeCli],
    ["CLI binary", cli],
    ["VSIX", vsix],
  ] as const) {
    if (!existsSync(path)) throw new SetupError(`${label} not found in container: ${path}`)
  }
  assertDriverBundle(driverDir, expectedDriverSha)
  if (!existsSync(seed)) throw new SetupError(`seed bundle not found in container: ${seed}`)
  const mcpFixture = process.env.KILO_STDIO_MCP_FIXTURE || join(driverDir, "mcp-lifecycle-stdio.js")
  if (!existsSync(mcpFixture)) throw new SetupError(`MCP fixture bundle not found in container: ${mcpFixture}`)

  const vsixDigest = sha256File(vsix)
  if (vsixDigest !== expectedVsixSha) {
    throw new SetupError(`Mounted VSIX digest ${vsixDigest} does not match expected ${expectedVsixSha}`)
  }
  const cliDigest = sha256File(cli)
  if (cliDigest !== expectedCliSha) {
    throw new SetupError(`Mounted CLI digest ${cliDigest} does not match expected ${expectedCliSha}`)
  }
  const cliVersionResult = await command(cli, ["--version"])
  const cliVersion = cliVersionResult.stdout.trim().split("\n")[0] ?? ""
  if (!cliVersion) throw new SetupError("CLI --version returned no version")

  const cliData = join(tmpdir(), "kmp-vscode-cli-data")
  mkdirSync(cliData, { recursive: true })
  const vscodeVersionResult = await command(vscodeCli, ["--no-sandbox", `--user-data-dir=${cliData}`, "--version"])
  const vscodeLines = vscodeVersionResult.stdout.trim().split("\n")
  const vscodeVersion = vscodeLines[0] ?? ""
  const vscodeCommit = vscodeLines[1] ?? ""
  if (vscodeVersion !== expectedVscodeVersion) {
    throw new SetupError(`VS Code version ${vscodeVersion || "(empty)"} does not match pinned ${expectedVscodeVersion}`)
  }
  if (vscodeCommit !== expectedVscodeCommit) {
    throw new SetupError(`VS Code commit ${vscodeCommit || "(empty)"} does not match pinned ${expectedVscodeCommit}`)
  }
  const vscodeDigest = sha256File(executable)
  const archiveFile = join(dirname(executable), "archive.sha256")
  if (!existsSync(archiveFile)) throw new SetupError(`VS Code archive checksum file not found at ${archiveFile}`)
  const archiveDigest = readFileSync(archiveFile, "utf8").trim()
  if (!/^[0-9a-f]{64}$/.test(archiveDigest))
    throw new SetupError(`VS Code archive checksum is invalid: ${archiveDigest}`)
  if (archiveDigest !== expectedVscodeSha) {
    throw new SetupError(`VS Code archive digest ${archiveDigest} does not match pinned ${expectedVscodeSha}`)
  }

  process.env.DISPLAY = display
  process.env.KILO_STDIO_MCP_FIXTURE = mcpFixture
  const cleanupFailures: string[] = []
  const sessionRoot = mkdtempSync(join(tmpdir(), "kmp-docker-"))
  const extensions = join(sessionRoot, "extensions")
  const installData = join(sessionRoot, "install-data")
  mkdirSync(extensions, { recursive: true })
  mkdirSync(installData, { recursive: true })

  const logs: string[] = []
  const screenshots: string[] = []
  const results: CaseResult[] = []
  let displayHandle: Awaited<ReturnType<typeof startDisplay>> | undefined
  let fatal: unknown
  try {
    displayHandle = await startDisplay(display, cleanupFailures)
    await command(vscodeCli, ["--no-sandbox", ...installArgs({ vsix, extensions, userData: installData })])
    const installed = readdirSync(extensions).find((name) => name.startsWith("kilocode.kilo-code-"))
    if (!installed) throw new SetupError("VS Code did not install the Kilo Code extension")
    const embedded = join(extensions, installed, "bin", "kilo")
    if (!existsSync(embedded)) throw new SetupError(`Installed extension is missing its Linux CLI at ${embedded}`)
    const embeddedDigest = sha256File(embedded)
    if (embeddedDigest !== expectedCliSha) {
      throw new SetupError(`Installed extension CLI digest ${embeddedDigest} does not match expected ${expectedCliSha}`)
    }
    console.log(`[policy-e2e] packaged extension installed (${installed})`)
    const runtime: Runtime = {
      artifactDir: artifactsDir,
      reportDir: hostArtifacts,
      executable,
      cli,
      extensions,
      seed: { command: "bun", args: [seed] },
      headless: true,
      signal: controller.signal,
      logs,
      screenshots,
      cleanupFailures,
      results,
    }
    if (session) await runSessionInteraction(session, runtime)
    else await runSelection(selection, runtime)
  } catch (error) {
    fatal = error
  } finally {
    await displayHandle?.stop()
    try {
      rmSync(sessionRoot, { recursive: true, force: true })
    } catch (error) {
      cleanupFailures.push(`Container temp cleanup failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const interrupted = state.interrupted
  if (fatal || interrupted) {
    finalizeResults({
      rows: session ? [{ id: session.id, title: session.title, group: "SESSION" }] : listScenarios(selection.tokens),
      results,
      interrupted,
      error: fatal ?? new Error("Interrupted"),
    })
  }
  if (interrupted) console.error("[policy-e2e] interrupted; remaining scenarios marked not_run")
  if (fatal && !interrupted) {
    console.error(`[policy-e2e] ${fatal instanceof Error ? fatal.message : String(fatal)}`)
  }
  const cleanup = cleanupFailures.length
    ? { status: "failed" as const, detail: cleanupFailures.join("; ") }
    : { status: "clean" as const }
  const displayOutput = {
    report: join(hostArtifacts, "report.json"),
    results: join(hostArtifacts, "results.json"),
  }
  const report = buildReport({
    commit,
    platform,
    versions: { vscode: vscodeVersion, vscodeCommit, cli: cliVersion, bun: Bun.version },
    digests: {
      vsix: vsixDigest,
      cli: cliDigest,
      driver: expectedDriverSha,
      image: expectedImageSha,
      vscode: vscodeDigest,
      vscodeArchive: archiveDigest,
    },
    selector: selection.tokens,
    results,
    directory: hostArtifacts,
    report: displayOutput.report,
    logs,
    screenshots,
    vsix: hostVsix,
    cleanup,
    ...(session ? { session: session.id } : {}),
  })
  await writeReports({ directory: artifactsDir, report })
  for (const line of summaryLines(report, displayOutput)) console.log(line)
  console.log(JSON.stringify(summaryObject(report, displayOutput)))
  if (!results.length) {
    console.error(session ? `Session interaction ${session.id} ran no cases` : "Managed policy E2E ran no scenarios")
  }
  const outcome = outcomeMessage({
    failed: report.counts.failed,
    blocked: report.counts.blocked,
    allowBlocked,
  })
  if (outcome) console.error(outcome)
  const cleanupError = cleanupMessage(report.cleanup)
  if (cleanupError) console.error(cleanupError)
  if (interrupted) return exitCode(report, { allowBlocked, interrupted: true })
  if (fatal) return errorExitCode(fatal)
  return exitCode(report, { allowBlocked })
}

main()
  .then((code) => {
    process.exitCode = code
  })
  .catch((error) => {
    console.error(`[policy-e2e] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = state.interrupted ? 130 : errorExitCode(error)
  })
