// Headful Docker + VNC managed-policy matrix. Runs inside the lab container, starts a real
// IntelliJ IDEA per session group, drives the packaged plugin through the loopback lab channel
// and captures full-display screenshots for every case.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { managedPolicyExitCode, type ManagedPolicyCleanup } from "../../../../kilo-e2e/src/managed-policy/report"
import {
  organizationID,
  prepareWorkspace,
  startManagedPolicyFixture,
  type ManagedPolicyFixture,
} from "../../../../kilo-e2e/src/managed-policy/fixture"
import { reload } from "../../../../kilo-e2e/src/managed-policy/scenarios"
import { check, Failure, type Command } from "../sandbox"
import { chats, exercise, Missing, pages, select } from "../run"
import {
  consentAction,
  consentStatePresent,
  consentStatus,
  firstRunWindow,
  propagateConsent,
  readIdeaIdentity,
  sessionVmOptions,
} from "./consent"
import { buildMatrixReport, matrixCommit, type MatrixCaseInput, type MatrixStatus } from "./report"
import { vncHostPort, vncUrl } from "./vnc"

export { firstRunWindow }

const STATE = process.env.KILO_LAB_STATE ?? "/state"
const WORK = process.env.KILO_LAB_WORK ?? "/work"
const IDEA = process.env.KILO_LAB_IDEA ?? "/opt/idea"
const BINARY = process.env.KILO_LAB_BINARY ?? ""
const PORT = process.env.KILO_LAB_PORT ?? "6335"
const DISPLAY = process.env.DISPLAY ?? ":99"
const ARTIFACTS = process.env.KILO_LAB_ARTIFACTS ?? join(WORK, "packages/kilo-jetbrains/.artifacts")
const HOST_ARTIFACTS = process.env.KILO_LAB_ARTIFACTS_HOST ?? ARTIFACTS
const COMMIT = process.env.KILO_LAB_COMMIT
const BLOCKED_DETAIL = process.env.KILO_LAB_BLOCKED_DETAIL
const BLOCKED_SCREENSHOT = process.env.KILO_LAB_BLOCKED_SCREENSHOT
const FAILED_DETAIL = process.env.KILO_LAB_FAILED_DETAIL
const EVIDENCE_FILE = process.env.KILO_LAB_EVIDENCE ?? join(STATE, "evidence.json")
const CORE_CWD = join(STATE, "system/kilo/cwd")

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function hostPath(path: string) {
  if (HOST_ARTIFACTS === ARTIFACTS) return path
  if (path === ARTIFACTS) return HOST_ARTIFACTS
  if (path.startsWith(`${ARTIFACTS}/`)) return join(HOST_ARTIFACTS, path.slice(ARTIFACTS.length + 1))
  return path
}

class FirstRun extends Failure {}
class ConsentRequired extends Failure {}
class Stopped extends Failure {}

const explain = (err: unknown) =>
  err instanceof Failure ? err.message : err instanceof Error ? `${err.name}: ${err.message}` : "Unexpected error"

type Run = { code: number; out: string; err: string }

async function run(
  cmd: string[],
  options: { cwd?: string; env?: Record<string, string>; timeout?: number } = {},
): Promise<Run> {
  const child = Bun.spawn(cmd, {
    cwd: options.cwd ?? STATE,
    env: { ...process.env, ...options.env },
    stdout: "pipe",
    stderr: "pipe",
    timeout: options.timeout ?? 120_000,
  })
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  return { code, out, err }
}

async function must(cmd: string[], options: { cwd?: string; env?: Record<string, string>; timeout?: number } = {}) {
  const result = await run(cmd, options)
  check(result.code === 0, `${cmd[0]} exited ${result.code}: ${(result.err || result.out).trim().slice(0, 500)}`)
  return result.out
}

async function windows() {
  const result = await run(["wmctrl", "-l"], { env: { DISPLAY }, timeout: 5_000 })
  if (result.code !== 0) return []
  return result.out
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const match = /^\S+\s+\S+\s+\S+\s+(.*)$/.exec(line)
      return match ? match[1]! : line
    })
}

async function captureDisplay(path: string) {
  await must(["scrot", "-o", path], { env: { DISPLAY }, timeout: 10_000 })
}

async function captureEvidence(path: string, label: string) {
  try {
    await captureDisplay(path)
    console.log(`${label}: ${hostPath(path)}`)
    return true
  } catch (err) {
    console.warn(`[headful] could not capture ${label.toLowerCase()}: ${explain(err)}`)
    return false
  }
}

async function fullscreen(project: string) {
  const deadline = Date.now() + 8_000
  while (Date.now() < deadline) {
    const listed = await run(["wmctrl", "-lx"], { env: { DISPLAY }, timeout: 5_000 })
    if (listed.code === 0) {
      const rows = listed.out.split("\n").filter(Boolean)
      const hit =
        rows.find((line) => /idea/i.test(line) && !/Settings|Agreement|Data Sharing/i.test(line)) ??
        rows.find((line) => line.includes(join(project).split("/").at(-1)!))
      if (hit) {
        const id = hit.split(/\s+/)[0]!
        const result = await run(["wmctrl", "-i", "-r", id, "-b", "add,fullscreen"], {
          env: { DISPLAY },
          timeout: 5_000,
        })
        if (result.code === 0) return true
      }
    }
    await Bun.sleep(250)
  }
  return false
}

function client(): Command {
  const url = `http://127.0.0.1:${PORT}/cmd`
  return async (action, value = "") => {
    const response = await fetch(url, {
      method: "POST",
      body: `${action}\t${value}`,
      signal: AbortSignal.timeout(action === "ready" ? 120_000 : 60_000),
    })
    const text = await response.text()
    const line = text.split(/\r?\n/).find((entry) => entry.startsWith("KILO_LAB:"))
    check(line, `Unexpected IDE channel response for ${action}: ${text.slice(0, 200)}`)
    const data: Record<string, string> = {}
    for (const pair of line.slice("KILO_LAB:".length).trim().split(/\s+/).filter(Boolean)) {
      const index = pair.indexOf("=")
      check(index > 0, `Malformed IDE channel reply for ${action}`)
      data[pair.slice(0, index)] = Buffer.from(pair.slice(index + 1), "base64").toString("utf8")
    }
    if (data.error) throw new Failure(`IDE ${action}: ${data.error}`)
    return data
  }
}

async function waitIdea(
  output: string,
  child: ReturnType<typeof Bun.spawn>,
  logPath: string,
  stopped: () => boolean,
  onShot?: (path: string) => void,
) {
  const deadline = Date.now() + 180_000
  let checkedWindows = 0
  let lastTitles = ""
  let lastStatus = Date.now()
  console.log("Waiting for the IntelliJ lab channel...")
  while (Date.now() < deadline) {
    if (stopped()) throw new Stopped("Interrupted")
    if (child.exitCode != null || child.signalCode != null) {
      const tail = existsSync(logPath) ? readFileSync(logPath, "utf8").trim().split("\n").slice(-20).join("\n") : ""
      throw new Failure(
        `IntelliJ exited before the lab channel was ready (code=${child.exitCode ?? child.signalCode})${tail ? `: ${tail}` : ""}`,
      )
    }
    const ping = await fetch(`http://127.0.0.1:${PORT}/ping`, { signal: AbortSignal.timeout(1_000) })
      .then((response) => response.ok)
      .catch(() => false)
    if (ping) return
    if (Date.now() - checkedWindows > 1_500) {
      checkedWindows = Date.now()
      const titles = await windows()
      const key = titles.join(" | ")
      if (key && key !== lastTitles) {
        lastTitles = key
        console.log(`IDE windows: ${key}`)
      }
      const hit = firstRunWindow(titles)
      if (hit) {
        const shot = join(output, "first-run.png")
        const captured = await captureEvidence(shot, "First-run screenshot")
        if (captured) onShot?.(shot)
        throw new FirstRun(
          `JetBrains first-run dialog detected: "${hit}". Rerun the lab with explicit --accept-consent to run the allowlisted consent flow, ` +
            `or complete it through noVNC (${vncUrl(vncHostPort())}). ` +
            (captured ? `Screenshot: ${hostPath(shot)}` : "Screenshot capture failed."),
        )
      }
      if (Date.now() - lastStatus > 15_000) {
        lastStatus = Date.now()
        console.log(`IDE status: starting (windows: ${key || "none"})`)
      }
    }
    await Bun.sleep(300)
  }
  const titles = await windows()
  const shot = join(output, "ide-timeout.png")
  const captured = await captureEvidence(shot, "Timeout screenshot")
  if (captured) onShot?.(shot)
  throw new Failure(
    `IntelliJ did not open the project within 180s (windows: ${titles.join(" | ") || "none"}; ` +
      `${captured ? `screenshot: ${hostPath(shot)}` : "screenshot capture failed"})`,
  )
}

async function stopIdea(child: ReturnType<typeof Bun.spawn>) {
  if (child.exitCode == null && child.signalCode == null) {
    child.kill("SIGTERM")
    const exited = await Promise.race([child.exited.then(() => true), Bun.sleep(8_000).then(() => false)])
    if (!exited) {
      child.kill("SIGKILL")
      await child.exited.catch(() => 0)
    }
  }
  if (!BINARY) return
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const alive = await run(["pgrep", "-f", BINARY], { timeout: 5_000 })
    if (alive.code !== 0 || !alive.out.trim()) return
    await run(["pkill", attempt < 3 ? "-TERM" : "-KILL", "-f", BINARY], { timeout: 5_000 })
    await Bun.sleep(300)
  }
}

async function sessionEnv(fixture: ManagedPolicyFixture, session: string, shell: string) {
  const home = fixture.env.HOME
  const tmp = join(home, "tmp")
  mkdirSync(tmp, { recursive: true })
  const sourceVm = process.env.IDEA_VM_OPTIONS ?? join(STATE, "idea.vmoptions")
  const vm = existsSync(sourceVm) ? readFileSync(sourceVm, "utf8") : undefined
  const vmPath = join(home, "idea.vmoptions")
  writeFileSync(vmPath, sessionVmOptions(home, vm))
  const config = JSON.parse(fixture.env.KILO_CONFIG_CONTENT) as Record<string, unknown> & {
    mcp?: { local?: { command?: string[] } }
    indexing?: unknown
  }
  config.snapshot = false
  if (session === "indexing") config.indexing = { enabled: true }
  if (config.mcp?.local?.command) {
    const entry = config.mcp.local.command[1]
    check(entry && existsSync(entry), `Missing local MCP fixture at ${entry}`)
  }
  return {
    ...fixture.env,
    HOME: home,
    USER: "ideuser",
    LOGNAME: "ideuser",
    PATH: `${home}/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    SHELL: shell,
    ZDOTDIR: home,
    TMPDIR: tmp,
    DISPLAY,
    DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS ?? `unix:path=${join(STATE, "run/bus")}`,
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? join(STATE, "run"),
    IDEA_PROPERTIES: process.env.IDEA_PROPERTIES ?? join(STATE, "idea.properties"),
    IDEA_VM_OPTIONS: vmPath,
    KILO_LAB_PORT: PORT,
    KILO_LAB_BINARY: BINARY,
    KILO_CONFIG_CONTENT: JSON.stringify(config),
    KILO_DISABLE_AUTOUPDATE: "1",
    KILO_DISABLE_DEFAULT_PLUGINS: "1",
    KILO_DISABLE_CLAUDE_CODE: "1",
    KILO_DISABLE_MODELS_FETCH: "1",
    npm_config_offline: "true",
    npm_config_fetch_retries: "0",
    npm_config_cache: join(home, "npm"),
    npm_config_userconfig: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CEILING_DIRECTORIES: `${dirname(CORE_CWD)}:${dirname(home)}`,
    ...(session === "apply-patch" && { KILO_E2E_LLM_URL: `${fixture.serverBase}/api/v1` }),
    ...(session === "code-mode" && { KILO_EXPERIMENTAL_CODE_MODE: "1" }),
    ...(session === "custom-tools" && { KILO_DISABLE_PROJECT_CONFIG: "0", KILO_PURE: "0" }),
  }
}

async function main(args: string[]) {
  const shell = args.includes("--zsh") ? "/bin/zsh" : "/bin/bash"
  const selectorArgs = args.filter((arg) => arg !== "--list" && arg !== "--zsh")
  const rows = (() => {
    try {
      return select(selectorArgs)
    } catch (err) {
      if (err instanceof Failure) throw err
      throw new Failure("Unknown scenario selector; use --list for IDs or supply a group like CFG or RELOAD")
    }
  })()
  const plan = Object.values(rows).flatMap((batch) => batch ?? [])
  if (args.includes("--list")) {
    console.log(plan.join("\n"))
    return 0
  }
  check(existsSync(EVIDENCE_FILE), `Missing lab evidence file ${EVIDENCE_FILE}`)
  const parsed: unknown = JSON.parse(readFileSync(EVIDENCE_FILE, "utf8"))
  if (!isRecord(parsed)) throw new Failure("Lab evidence file is not a JSON object")
  const evidence = parsed
  const commit = (() => {
    try {
      return matrixCommit(COMMIT)
    } catch (err) {
      throw new Failure(explain(err))
    }
  })()
  mkdirSync(ARTIFACTS, { recursive: true })
  check(realpathSync(ARTIFACTS) === ARTIFACTS, "Expected local artifacts directory")
  const output = mkdtempSync(join(ARTIFACTS, "policy-"))
  for (const dir of ["img", "logs"]) mkdirSync(join(output, dir), { recursive: true })
  const hosted = hostPath(output)
  console.log(`Headful Docker UI evidence: ${hosted}`)
  const titles = new Map([...pages, ...reload, ...chats].map((row) => [row.id, row.title]))
  const results = new Map<string, MatrixCaseInput>(
    plan.map((id) => [id, { id, title: titles.get(id), status: "NOT_RUN", detail: "Not executed", shots: [] }]),
  )
  const extraShots: string[] = []
  const logs: string[] = []
  const cleanupState: ManagedPolicyCleanup = { status: "skipped", detail: "Run in progress" }
  const writeReport = () => {
    const report = buildMatrixReport({
      evidence,
      shell,
      selector: selectorArgs,
      cases: [...results.values()],
      artifacts: {
        directory: hosted,
        screenshots: extraShots,
        logs,
      },
      commit,
      cleanup: cleanupState,
    })
    writeFileSync(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n")
    return report
  }
  writeReport()
  if (BLOCKED_DETAIL) {
    const detail = `Consent required: ${BLOCKED_DETAIL}`
    for (const [id, row] of results) results.set(id, { ...row, status: "BLOCKED", detail })
    cleanupState.status = "skipped"
    cleanupState.detail = "Consent required before sessions started"
    if (BLOCKED_SCREENSHOT && existsSync(BLOCKED_SCREENSHOT)) extraShots.push(hostPath(BLOCKED_SCREENSHOT))
    const report = writeReport()
    console.log(`Report: ${join(hosted, "report.json")}`)
    console.log(report.counts)
    return 0
  }
  if (FAILED_DETAIL) {
    cleanupState.status = "failed"
    cleanupState.detail = FAILED_DETAIL
    for (const [id, row] of results) results.set(id, { ...row, detail: FAILED_DETAIL })
    const report = writeReport()
    console.log(`Report: ${join(hosted, "report.json")}`)
    console.log(report.counts)
    return 0
  }
  const lock = join(ARTIFACTS, "policy-headful.lock")
  let stopped = false
  let blocked = false
  let locked = false
  const stop = () => {
    stopped = true
  }
  try {
    if (!BINARY) throw new Failure("KILO_LAB_BINARY is not set")
    const idea = readIdeaIdentity(IDEA, join(dirname(IDEA), "idea.sha256"))
    const status = consentStatus(join(STATE, "consent.json"), idea)
    const gate = consentAction({
      status,
      state: consentStatePresent(join(STATE, "home"), join(STATE, "config"), idea.build),
      auto: false,
    })
    if (gate.action !== "reuse") {
      const shot = join(output, "consent-required.png")
      const captured = await captureEvidence(shot, "Consent-required screenshot")
      if (captured) extraShots.push(hostPath(shot))
      const detail = `Consent required: ${gate.reason}`
      for (const [id, row] of results) results.set(id, { ...row, status: "BLOCKED", detail })
      cleanupState.status = "skipped"
      cleanupState.detail = "Consent required before sessions started"
      const report = writeReport()
      console.log(`Report: ${join(hosted, "report.json")}`)
      console.log(report.counts)
      throw new ConsentRequired(
        `Consent marker is missing or invalid: ${gate.reason}. Run the lab with explicit --accept-consent or complete consent through noVNC ` +
          `(${vncUrl(vncHostPort())}). ` +
          (captured ? `Screenshot: ${hostPath(shot)}` : "Screenshot capture failed."),
      )
    }
    check(!existsSync(lock), "Headful policy lab already active; inspect .artifacts/policy-headful.lock")
    writeFileSync(lock, String(process.pid), { flag: "wx" })
    locked = true
    process.on("SIGINT", stop)
    process.on("SIGTERM", stop)
    for (const [session, batch] of Object.entries(rows)) {
      if (stopped) break
      if (!batch) continue
      const dir = mkdtempSync(join(tmpdir(), "kilo-policy-"))
      const project = join(dir, "workspace")
      rmSync(CORE_CWD, { recursive: true, force: true })
      mkdirSync(CORE_CWD, { recursive: true })
      prepareWorkspace(project, dir)
      const page = pages.find((row) => row.id === session)
      const fixture = startManagedPolicyFixture({
        home: join(dir, "home"),
        workspace: project,
        options: {
          ...page?.fixture,
          byok: session === "settings",
          stdioMcp: batch.some((id) => id.includes("stdio")),
          customTools: session === "custom-tools",
          localPermission:
            session === "local-permissions"
              ? { read: "ask", grep: { hello: "deny" }, bash: { "echo local-deny": "deny" } }
              : undefined,
        },
      })
      fixture.setProfile(page?.profile ?? { hasPersonalAccount: true })
      fixture.setPolicy({ kind: "document" })
      const env = await sessionEnv(fixture, session, shell)
      const ghStub = join(fixture.env.HOME, "bin/gh")
      writeFileSync(
        ghStub,
        [
          "#!/bin/sh",
          'if [ "$1" = "auth" ] && [ "$2" = "status" ]; then echo "Logged in to github.com as e2e-lab"; exit 0; fi',
          'if [ "$1" = "--version" ]; then echo "gh version 2.74.0 (2026-01-01)"; exit 0; fi',
          'if [ "$1" = "pr" ] && [ "$2" = "list" ]; then echo "[]"; exit 0; fi',
          'if [ "$1" = "api" ]; then echo "{}"; exit 0; fi',
          "exit 0",
          "",
        ].join("\n"),
      )
      chmodSync(ghStub, 0o755)
      propagateConsent(join(STATE, "home"), {
        home: fixture.env.HOME,
        data: fixture.env.XDG_DATA_HOME,
      })
      mkdirSync(join(project, ".idea"), { recursive: true })
      const init = (target: string) =>
        must(["git", "init", "--template=", "-q", target], { cwd: project, env, timeout: 30_000 })
      await init(project)
      if (session === "custom-tools") await init(CORE_CWD)
      if (!page?.loginOnly) {
        await must([BINARY, "account", "login", "--device"], { cwd: project, env, timeout: 60_000 })
        await must([BINARY, "account", "select-organization", organizationID, "--device"], {
          cwd: project,
          env,
          timeout: 60_000,
        })
      }
      if (page) fixture.setPolicy(page.policy)
      rmSync(join(fixture.env.HOME, "data/kilo/managed-permissions-v1"), { recursive: true, force: true })
      env.KILO_LAB_LOG = join(output, "logs", `${session}.log`)
      logs.push(hostPath(env.KILO_LAB_LOG))
      let child: ReturnType<typeof Bun.spawn> | undefined
      const record = (id: string, status: MatrixStatus, detail: string, shots: string[] = []) => {
        results.set(id, {
          id,
          title: titles.get(id),
          status,
          detail,
          shots,
          requests: fixture.modelRequests(),
          tools: fixture.toolResults().length,
          mcp: fixture.mcpCalls().length,
          revisions: fixture.policyFetches(),
        })
        console.log(`${status} ${id}: ${detail}`)
        writeReport()
      }
      try {
        for (const lock of [join(STATE, "config/.lock"), join(STATE, "system/.lock"), join(STATE, "system/.pid")]) {
          rmSync(lock, { force: true })
        }
        child = Bun.spawn(["bash", "-c", 'exec "$0" "$1" >> "$KILO_LAB_LOG" 2>&1', join(IDEA, "bin/idea"), project], {
          cwd: project,
          env,
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
        })
        await waitIdea(
          output,
          child,
          env.KILO_LAB_LOG ?? "",
          () => stopped,
          (path) => extraShots.push(hostPath(path)),
        )
        await Bun.sleep(400)
        const expanded = await fullscreen(project)
        if (!expanded) console.warn(`[headful] could not fullscreen the IDE window for ${session}`)
        const cmd = client()
        const ready = await cmd("ready")
        check(
          ready.version === evidence.cliVersion && ready.org === (page?.loginOnly ? "" : organizationID),
          `Unexpected running Core or selected organization: ${JSON.stringify(ready)}`,
        )
        if (page?.loginOnly) await cmd("login")
        for (const id of batch) {
          if (stopped) break
          await cmd("dismiss").catch((err) => {
            console.warn(`[headful] dismiss failed before ${id}: ${explain(err)}`)
          })
          if (!page) fixture.resetCounters()
          const shots: string[] = []
          try {
            const detail = await exercise(id, fixture, cmd, output, {
              headful: true,
              snapshot: async (name, target) => {
                await Bun.sleep(180)
                await captureDisplay(join(target, "img", `${name}.png`))
                shots.push(name)
              },
              picker: async (name) => {
                await cmd("picker")
                await Bun.sleep(300)
                try {
                  await captureDisplay(join(output, "img", `${name}.png`))
                  shots.push(name)
                } finally {
                  await must(["xdotool", "key", "Escape"], { env: { DISPLAY }, timeout: 5_000 })
                  const end = Date.now() + 5_000
                  while (true) {
                    const state = await cmd("pickerOpen")
                    if (state.open !== "true") break
                    check(Date.now() < end, `Model picker popup did not close for ${name}`)
                    await Bun.sleep(100)
                  }
                  await Bun.sleep(100)
                }
              },
              hover: async () => {
                await cmd("hover")
              },
              unhover: async () => {
                await cmd("unhover")
              },
              overlaySwitch: async (org) => {
                await cmd("switchOverlay", org)
              },
              reopenProfile: async () => {
                await cmd("settings", "profile")
              },
            })
            record(id, "PASS", detail, shots)
          } catch (err) {
            if (err instanceof FirstRun) throw err
            if (stopped) throw new Stopped("Interrupted")
            if (!(err instanceof Failure)) console.error(err)
            const absent = chats.find((row) => row.id === id)?.notApplicableWhenMissing
            record(
              id,
              err instanceof Missing ? (absent ? "NOT_APPLICABLE" : "UNAVAILABLE") : "FAIL",
              explain(err),
              shots,
            )
            if (!(err instanceof Missing)) {
              await cmd("abort").catch((abortErr) => {
                console.warn(`[headful] abort failed for ${id}: ${explain(abortErr)}`)
              })
            }
          }
        }
      } catch (err) {
        if (err instanceof FirstRun) {
          blocked = true
          cleanupState.status = "skipped"
          cleanupState.detail = "IDE retained for VNC fallback inspection"
          for (const id of batch) if (results.get(id)?.status === "NOT_RUN") record(id, "NOT_RUN", explain(err))
          writeReport()
          throw err
        }
        if (!(err instanceof Stopped)) {
          for (const id of batch) if (results.get(id)?.status === "NOT_RUN") record(id, "NOT_RUN", explain(err))
        }
      } finally {
        if (!blocked) {
          if (child) await stopIdea(child)
          fixture.stop()
          rmSync(dir, { recursive: true, force: true })
        }
      }
    }
    cleanupState.status = "clean"
    delete cleanupState.detail
    const report = writeReport()
    console.log(`Report: ${join(hosted, "report.json")}`)
    console.log(report.counts)
    if (managedPolicyExitCode(report) !== 0) process.exitCode = 1
    return 0
  } catch (err) {
    if (!(err instanceof FirstRun) && !(err instanceof ConsentRequired)) {
      cleanupState.status = "failed"
      cleanupState.detail = explain(err)
      for (const [id, row] of results) {
        if (row.status === "NOT_RUN") results.set(id, { ...row, detail: explain(err) })
      }
      const report = writeReport()
      console.log(`Report: ${join(hosted, "report.json")}`)
      console.log(report.counts)
    }
    throw err
  } finally {
    if (locked) rmSync(lock, { force: true })
    process.off("SIGINT", stop)
    process.off("SIGTERM", stop)
  }
}

if (import.meta.main) {
  await main(process.argv.slice(2))
    .then((code) => {
      if (code) process.exit(code)
    })
    .catch((err) => {
      console.error(explain(err))
      process.exit(err instanceof FirstRun || err instanceof ConsentRequired ? 3 : 1)
    })
}
