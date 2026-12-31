import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  MANAGED_POLICY_CONTEXT_TOKENS,
  v2CaseSupport,
  v2FixtureOptionsForCase,
} from "@kilocode/kilo-e2e/managed-policy"
import {
  buildChatScenarios,
  buildUiScenarios,
  listManagedPolicyScenarios,
  type ChatScenario,
  type ManagedPolicyCatalogEntry,
  type UiScenario,
} from "@kilocode/kilo-e2e/managed-policy/scenarios"
import { managedPolicyExitCode, writeManagedPolicyReport } from "@kilocode/kilo-e2e/managed-policy/report"
import { runChatGroup } from "./chat"
import { runDrill } from "./drill"
import { startDisplay, stopDisplaySync } from "./fixture"
import { runReloadCase } from "./reload"
import {
  createTuiReport,
  scanTuiArtifacts,
  validateTuiEvidence,
  type TuiCaseResult,
  type TuiRun,
} from "./report"
import { command, mode, outputRoot, prepareArtifactDirs, binary } from "./tmux"
import { runUiCase } from "./ui"

export function platformFromTarget(target: string) {
  const [os, arch] = target.split("-")
  if (!os || !arch) return target
  return `${os}/${arch === "x64" ? "amd64" : arch}`
}

function sha256File(path: string) {
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex")
  } catch {
    return ""
  }
}

async function binaryVersion() {
  try {
    const { stdout } = await command(binary, ["--version"], { timeout: 15000 })
    const line = stdout.trim().split("\n").find((item) => item.trim().length > 0)
    if (line) return line.trim()
  } catch {
    // version command is best effort
  }
  return ""
}

function selectedEntries() {
  const raw = process.env.KILO_SELECTORS ?? ""
  const tokens = raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
  return listManagedPolicyScenarios(tokens)
}

export type CatalogRunOptions = {
  entries?: readonly ManagedPolicyCatalogEntry[]
  runners?: {
    runUiCase?: (scenario: UiScenario, cases: TuiCaseResult[]) => Promise<void>
    runReloadCase?: (entry: { id: string; title: string }, cases: TuiCaseResult[]) => Promise<void>
    runChatGroup?: (input: {
      id: string
      options: ReturnType<typeof v2FixtureOptionsForCase>
      scenarios: ChatScenario[]
      cases: TuiCaseResult[]
    }) => Promise<void>
  }
}

export async function runCatalog(cases: TuiCaseResult[], options: CatalogRunOptions = {}) {
  const entries = options.entries ?? selectedEntries()
  const executeUi = options.runners?.runUiCase ?? runUiCase
  const executeReload = options.runners?.runReloadCase ?? runReloadCase
  const executeChat = options.runners?.runChatGroup ?? runChatGroup
  const chatById = new Map(
    buildChatScenarios(MANAGED_POLICY_CONTEXT_TOKENS).map((item) => [item.id, item] as const),
  )
  const uiById = new Map(buildUiScenarios().map((item) => [item.id, item] as const))
  const results = new Map<string, TuiCaseResult>()

  interface ChatBucket {
    options: ReturnType<typeof v2FixtureOptionsForCase>
    scenarios: ChatScenario[]
  }
  const chatBuckets = new Map<string, ChatBucket>()
  const ordered: ManagedPolicyCatalogEntry[] = []

  for (const entry of entries) {
    const support = v2CaseSupport(entry.id)
    if (support.status === "not_applicable") {
      results.set(entry.id, {
        id: entry.id,
        title: entry.title,
        group: entry.group,
        result: "not_applicable",
        attribution: `N/A — ${support.reason ?? "not applicable in v2"}`,
        screenshots: [],
        observed: support.reason ?? "not applicable in v2",
      })
      continue
    }
    const scenario = chatById.get(entry.id)
    if (entry.group === "CFG") {
      const ui = uiById.get(entry.id)
      if (!ui) {
        results.set(entry.id, {
          id: entry.id,
          title: entry.title,
          group: entry.group,
          result: "failed",
          attribution: "harness",
          screenshots: [],
          observed: "",
          error: `Missing UI scenario definition for ${entry.id}`,
        })
        continue
      }
      ordered.push(entry)
      continue
    }
    if (entry.group === "RELOAD") {
      ordered.push(entry)
      continue
    }
    if (!scenario) {
      results.set(entry.id, {
        id: entry.id,
        title: entry.title,
        group: entry.group,
        result: "failed",
        attribution: "harness",
        screenshots: [],
        observed: "",
        error: `Missing chat scenario definition for ${entry.id}`,
      })
      continue
    }
    ordered.push(entry)
    const options = v2FixtureOptionsForCase(entry.id, entry.session)
    const key = `${entry.session ?? "default"}:${JSON.stringify(options)}`
    const bucket = chatBuckets.get(key) ?? { options, scenarios: [] }
    bucket.scenarios.push(scenario)
    chatBuckets.set(key, bucket)
  }

  for (const entry of ordered) {
    if (entry.group !== "CFG") continue
    const ui = uiById.get(entry.id)!
    const temp: TuiCaseResult[] = []
    await executeUi(ui, temp)
    for (const item of temp) results.set(item.id, item)
  }
  for (const entry of ordered) {
    if (entry.group !== "RELOAD") continue
    const temp: TuiCaseResult[] = []
    await executeReload(entry, temp)
    for (const item of temp) results.set(item.id, item)
  }
  for (const bucket of chatBuckets.values()) {
    const temp: TuiCaseResult[] = []
    await executeChat({
      id: "chat",
      options: bucket.options,
      scenarios: bucket.scenarios,
      cases: temp,
    })
    for (const item of temp) results.set(item.id, item)
  }

  const output: TuiCaseResult[] = []
  for (const entry of entries) {
    const found = results.get(entry.id)
    if (found) {
      output.push(found)
      continue
    }
    output.push({
      id: entry.id,
      title: entry.title,
      group: entry.group,
      result: "failed",
      attribution: "harness",
      screenshots: [],
      observed: "",
      error: `Scenario ${entry.id} produced no result`,
    })
  }
  cases.push(...output)
}

async function main() {
  prepareArtifactDirs()
  const startedAt = new Date().toISOString()
  const cases: TuiCaseResult[] = []
  const drill = process.env.KILO_DRILL === "1"
  try {
    await startDisplay()
    if (drill) {
      await runDrill(cases)
    } else {
      await runCatalog(cases)
    }
  } catch (error) {
    console.error(`[policy-tui] runner error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`)
    if (!cases.length) {
      const entries = drill
        ? [
            { id: "DRILL-ALLOW", title: "Drill allow", group: "DRL" },
            { id: "DRILL-DENY", title: "Drill deny", group: "DRL" },
            { id: "DRILL-MANUAL-ASK", title: "Drill manual ask", group: "DRL" },
            { id: "DRILL-RELOAD", title: "Drill reload", group: "DRL" },
            { id: "DRILL-FAILING-ASSERTION", title: "Drill failing assertion", group: "DRL" },
          ]
        : selectedEntries()
      for (const entry of entries) {
        cases.push({
          id: entry.id,
          title: entry.title,
          group: entry.group,
          result: "failed",
          attribution: "harness",
          screenshots: [],
          observed: "",
          error: `Runner error: ${error instanceof Error ? error.message : String(error)}`,
        })
      }
    }
  } finally {
    stopDisplaySync()
  }
  const artifacts = scanTuiArtifacts(outputRoot)
  const binarySha = /^[0-9a-f]{64}$/.test(process.env.KILO_BINARY_SHA ?? "")
    ? process.env.KILO_BINARY_SHA!
    : sha256File(binary)
  const driverSha = /^[0-9a-f]{64}$/.test(process.env.KILO_DRIVER_SHA ?? "")
    ? process.env.KILO_DRIVER_SHA!
    : sha256File("/artifacts/driver/container.js")
  const mcpSha = /^[0-9a-f]{64}$/.test(process.env.KILO_MCP_SHA ?? "")
    ? process.env.KILO_MCP_SHA!
    : sha256File("/artifacts/driver/mcp-lifecycle-stdio.js")
  const target = process.env.KILO_TARGET ?? `${process.platform}-${process.arch}`
  const run: TuiRun = {
    mode,
    selectors: drill
      ? ["drill"]
      : (process.env.KILO_SELECTORS ?? "")
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean),
    startedAt,
    finishedAt: new Date().toISOString(),
    binaryVersion: await binaryVersion(),
    binarySha256: binarySha,
    target,
    platform: process.env.KILO_PLATFORM ?? platformFromTarget(target),
    bun: Bun.version,
    image: process.env.KILO_IMAGE ?? "unknown",
    display: "1440x900x24 Xvfb",
    terminal: "xterm DejaVu Sans Mono 11 fullscreen",
    tmux: "159x46 PTY",
    driverScript: "/artifacts/driver/container.js",
  }
  const report = createTuiReport({
    run,
    cases,
    selector: run.selectors,
    commit: process.env.KILO_COMMIT ?? null,
    platform: run.target,
    versions: { cli: run.binaryVersion || "unknown", bun: Bun.version },
    digests: { cli: binarySha, driver: driverSha, mcpFixture: mcpSha },
    artifactsDir: outputRoot,
    logs: artifacts.logs,
    screenshots: artifacts.screenshots,
    cleanup: { status: "skipped", detail: "Container cleanup is recorded by the host runner" },
  })
  try {
    validateTuiEvidence(report, outputRoot)
  } catch (error) {
    console.error(`[policy-tui] evidence validation failed: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
  await writeManagedPolicyReport(join(outputRoot, "report.json"), report)
  console.log(`[policy-tui] results: ${JSON.stringify(report.counts)}`)
  console.log(`[policy-tui] report: ${join(outputRoot, "report.json")}`)
  process.exit(managedPolicyExitCode(report))
}

if (import.meta.main) await main()
