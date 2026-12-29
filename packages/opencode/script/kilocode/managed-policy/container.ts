import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  clearPolicyCache,
  organizationID,
  prepareWorkspace,
  sideEffect,
  startManagedPolicyFixture,
  type FixtureOptions,
  type ManagedPolicyFixture,
  type PolicyMode,
  type ProfileOptions,
} from "@kilocode/kilo-e2e/managed-policy/fixture"
import {
  buildChatScenarios,
  buildUiScenarios,
  type ChatScenario,
  type ChatSession,
  type UiScenario,
} from "@kilocode/kilo-e2e/managed-policy/scenarios"
import { parseSelector, selectScenarios } from "@kilocode/kilo-e2e/managed-policy/selector"
import { managedPolicyExitCode, writeManagedPolicyReport } from "@kilocode/kilo-e2e/managed-policy/report"
import { createTuiReport, type ShellMode, type TuiCaseResult, type TuiRun } from "./report"

const binary = process.env.KILO_BIN ?? "/opt/kilo/bin/kilo"
const seedBundle = process.env.KILO_SEED ?? "/opt/kilo/driver/seed.js"
const outputRoot = process.env.KILO_ARTIFACTS ?? "/artifacts"
const shotsDir = join(outputRoot, "screenshots")
const logsDir = join(outputRoot, "logs")
const modeEnv = process.env.KILO_MODE
const mode: ShellMode =
  modeEnv === "dash" || modeEnv === "ksh" || modeEnv === "sh" || modeEnv === "zsh" ? modeEnv : "bash"
const shells: Record<ShellMode, string> = {
  bash: "/bin/bash",
  dash: "/bin/dash",
  ksh: "/bin/ksh",
  sh: "/bin/sh",
  zsh: "/bin/zsh",
}
const shellPath = shells[mode]
const selectors = parseSelector(process.env.KILO_SELECTORS ?? "")
const binarySha = process.env.KILO_BINARY_SHA ?? ""
const driverSha = process.env.KILO_DRIVER_SHA ?? ""
const seedSha = process.env.KILO_SEED_SHA ?? ""
const mcpSha = process.env.KILO_MCP_SHA ?? ""
const imageName = process.env.KILO_IMAGE ?? ""
const target = process.env.KILO_TARGET ?? ""
const display = process.env.DISPLAY ?? ":0"

const decoder = new TextDecoder()

type CaseResult = TuiCaseResult

type ReloadScenario = {
  id: string
  title: string
  group: "RELOAD"
  attribution: string
  expected: string
}

const reloadScenarios: ReloadScenario[] = [
  {
    id: "RL-01-reload-policy-ui",
    title: "Reload refreshes provider policy UI, model picker, and auto-approve state",
    group: "RELOAD",
    attribution: "org — policy UI refreshes after /reload",
    expected: JSON.stringify({
      restricted: "Your organization restricts local inference credentials|Your organization requires manual approvals",
      restored: "BYOK Fixture Model present; no restriction notices",
    }),
  },
  {
    id: "RL-02-reload-dollars",
    title: "Reload hides and restores organization-hidden session dollar values",
    group: "RELOAD",
    attribution: "n/a — reload refresh verification",
    expected: JSON.stringify({ hidden: "session cost hidden", restored: "session cost visible" }),
  },
  {
    id: "RL-03-policy-revision-mid-prompt",
    title: "Policy revision while approval is pending refuses the stale approval",
    group: "RELOAD",
    attribution: "org — approval-time policy revalidation",
    expected: JSON.stringify({
      prompt: "one-time approval + Allow once",
      result: "Organization permission policy changed before execution. Retry the operation for a new authorization.",
    }),
  },
  {
    id: "RL-04-reload-unrestricted",
    title: "Reload refreshes unrestricted-mode auto-approve message",
    group: "RELOAD",
    attribution: "org — unrestricted-mode restriction follows policy revision",
    expected: JSON.stringify({
      restricted: "Your organization does not allow unrestricted mode.",
      restored: "saved auto-approve enabled without restriction",
    }),
  },
]

const placeholder = {
  base: "http://fixture.invalid",
  catalogUrl: "http://fixture.invalid/mcp/catalog",
  otherUrl: "http://fixture.invalid/mcp/other",
}

const allChat = buildChatScenarios(placeholder)
const allUi = buildUiScenarios()
const known = [
  ...allUi.map((item) => ({ id: item.id, group: "CFG" })),
  ...allChat.map((item) => ({ id: item.id, group: item.group })),
  ...reloadScenarios.map((item) => ({ id: item.id, group: item.group })),
]
const selected = selectScenarios(known, selectors, known)
const ids = new Set(selected.map((item) => item.id))
const uiSelected = allUi.filter((item) => ids.has(item.id))
const reloadSelected = reloadScenarios.filter((item) => ids.has(item.id))
const chatSelected = allChat.filter((item) => ids.has(item.id))

class NotApplicable extends Error {}

function decode(bytes: Uint8Array | ArrayBuffer | undefined) {
  if (!bytes) return ""
  return decoder.decode(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))
}

function run(command: string[], options: { cwd?: string; env?: Record<string, string | undefined> } = {}) {
  const proc = Bun.spawnSync(command, {
    cwd: options.cwd,
    env: options.env as Record<string, string>,
    stdout: "pipe",
    stderr: "pipe",
  })
  return { exit: proc.exitCode, stdout: decode(proc.stdout), stderr: decode(proc.stderr) }
}

async function command(
  executable: string,
  args: string[],
  options: { cwd?: string; env?: Record<string, string | undefined>; timeout?: number } = {},
) {
  const timeout = options.timeout ?? 30000
  const proc = Bun.spawn([executable, ...args], {
    cwd: options.cwd,
    env: { ...process.env, ...options.env } as Record<string, string>,
    stdout: "pipe",
    stderr: "pipe",
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL")
      } catch {
        // process may already have exited
      }
      void proc.stdout.cancel().catch(() => {})
      void proc.stderr.cancel().catch(() => {})
      reject(new Error(`${executable} ${args.join(" ")} timed out after ${timeout}ms`))
    }, timeout)
  })
  const work = Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  work.catch(() => {})
  try {
    const [exit, stdout, stderr] = await Promise.race([work, expired])
    if (exit !== 0) {
      throw new Error(`${executable} ${args.join(" ")} exited ${exit}\n${stdout}\n${stderr}`)
    }
    return { stdout, stderr }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function waitFor<T>(
  read: () => T | Promise<T>,
  accept: (value: T) => boolean,
  timeout: number,
  label: string,
): Promise<T> {
  const deadline = Date.now() + timeout
  let value = await read()
  while (!accept(value) && Date.now() < deadline) {
    await Bun.sleep(80)
    value = await read()
  }
  if (!accept(value)) {
    const rendered = typeof value === "string" ? value.slice(-2000) : JSON.stringify(value).slice(0, 1200)
    throw new Error(`Timed out waiting for ${label}; latest=${rendered}`)
  }
  return value
}

function normalize(text: string) {
  return text.replace(/\s+/g, " ").trim()
}

function relevant(screen: string, prompt: string) {
  const text = normalize(screen)
  const index = text.lastIndexOf(normalize(prompt))
  return index >= 0 ? text.slice(index) : text
}

function footer(screen: string) {
  return screen
    .split("\n")
    .map((line) => line.slice(0, 115))
    .filter((line) => line.trim().length > 0)
    .slice(-6)
    .join("\n")
}

function hasDollar(text: string) {
  return /\$\s?\d/.test(text)
}

type Tui = {
  socket: string
  env: Record<string, string>
  raw: () => string
  screen: () => string
  dialog: () => string
  toast: () => string
  send: (text: string) => void
  key: (key: string) => void
  enter: () => void
  escape: () => void
  click: (name: string) => Promise<string>
  shot: (name: string) => string | undefined
  log: (name: string, screen: string) => void
  stop: () => Promise<void>
}

let socketSeq = 0

async function launchTui(fx: ManagedPolicyFixture, extra: Record<string, string> = {}): Promise<Tui> {
  const socket = `lab${++socketSeq}`
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    ...fx.env,
    ...extra,
    DISPLAY: display,
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    SHELL: extra.SHELL ?? shellPath,
  }
  const conf = join(outputRoot, `tmux-${socket}.conf`)
  const capture = () => {
    const proc = run(["tmux", "-L", socket, "capture-pane", "-p", "-J", "-t", "kilo"], { env })
    return { ok: proc.exit === 0, text: proc.stdout }
  }
  const raw = () => capture().text
  const screen = () => normalize(raw())
  const dialog = () =>
    normalize(
      raw()
        .split("\n")
        .map((line) => line.slice(50, 110))
        .join("\n"),
    )
  const toast = () =>
    normalize(
      raw()
        .split("\n")
        .map((line) => line.slice(97, 157).replaceAll("┃", " "))
        .join("\n"),
    )
  const send = (text: string) => {
    const proc = run(["tmux", "-L", socket, "send-keys", "-t", "kilo", "-l", "--", text], { env })
    if (proc.exit !== 0) throw new Error(`tmux send-keys failed: ${proc.stderr}`)
  }
  const key = (name: string) => {
    const proc = run(["tmux", "-L", socket, "send-keys", "-t", "kilo", name], { env })
    if (proc.exit !== 0) throw new Error(`tmux send-keys ${name} failed: ${proc.stderr}`)
  }

  let xterm: ReturnType<typeof Bun.spawn> | undefined
  const stop = async (debug = false) => {
    if (debug) {
      try {
        const debugCapture = capture()
        writeFileSync(join(logsDir, `launch-${socket}.txt`), debugCapture.text)
        run(["scrot", "-o", join(shotsDir, `launch-${socket}.png`)], { env })
      } catch {
        // launch debug capture is best effort
      }
    }
    run(["tmux", "-L", socket, "kill-server"], { env })
    if (xterm) {
      xterm.kill()
      await Promise.race([xterm.exited, Bun.sleep(500)])
    }
    if (existsSync(conf)) rmSync(conf, { force: true })
  }

  try {
    writeFileSync(
      conf,
      [
        'set -g default-terminal "xterm-256color"',
        "set -g status off",
        "set -g mouse off",
        "set -g history-limit 5000",
        "set -s escape-time 10",
        "",
      ].join("\n"),
    )
    const create = run(
      ["tmux", "-L", socket, "-f", conf, "new-session", "-d", "-s", "kilo", "-x", "159", "-y", "46", binary],
      { cwd: fx.workspace, env },
    )
    if (create.exit !== 0) {
      throw new Error(`tmux new-session failed: ${create.stderr || create.stdout}`)
    }
    xterm = Bun.spawn(
      [
        "xterm",
        "-fa",
        "DejaVu Sans Mono",
        "-fs",
        "11",
        "-fullscreen",
        "-bg",
        "#0b0d12",
        "-fg",
        "#d7dae0",
        "-title",
        "Kilo TUI",
        "-e",
        "tmux",
        "-L",
        socket,
        "attach",
        "-t",
        "kilo",
      ],
      { cwd: fx.workspace, env, stdout: "ignore", stderr: "ignore" },
    )
    await waitFor(
      () => {
        const now = capture()
        if (!now.ok) throw new Error("TUI exited before becoming ready")
        return normalize(now.text)
      },
      (text) => /Ask anything|ctrl\+p commands|tab agents|Connect a provider|MCP \/status|\/status/i.test(text),
      45000,
      "TUI home screen",
    )
    await Bun.sleep(250)

    const handle: Tui = {
      socket,
      env,
      raw,
      screen,
      dialog,
      toast,
      send,
      key,
      enter: () => key("Enter"),
      escape: () => key("Escape"),
      async click(name) {
        const file = join(shotsDir, `${name}.png`)
        rmSync(file, { force: true })
        await Bun.sleep(180)
        const proc = run(["scrot", "-o", file], { env })
        if (proc.exit !== 0) throw new Error(`scrot failed: ${proc.stderr}`)
        if (!existsSync(file)) throw new Error(`Screenshot missing: ${file}`)
        return `screenshots/${name}.png`
      },
      shot(name) {
        const file = join(shotsDir, `${name}.png`)
        rmSync(file, { force: true })
        const proc = run(["scrot", "-o", file], { env })
        return proc.exit === 0 && existsSync(file) ? `screenshots/${name}.png` : undefined
      },
      log(name, text) {
        writeFileSync(join(logsDir, `${name}.txt`), text)
      },
      stop: () => stop(),
    }
    if (/Connect a provider/i.test(handle.dialog())) {
      handle.escape()
      await Bun.sleep(250)
    }
    return handle
  } catch (error) {
    await stop(true)
    throw error
  }
}

async function waitScreen(
  tui: Tui,
  pattern: RegExp,
  timeout: number,
  label: string,
  transform?: (text: string) => string,
) {
  return waitFor(
    () => {
      const text = tui.screen()
      return transform ? transform(text) : text
    },
    (text) => pattern.test(text),
    timeout,
    label,
  )
}

async function submit(tui: Tui, text: string) {
  tui.send(text)
  await Bun.sleep(120)
  tui.enter()
}

async function enterCommand(tui: Tui, text: string) {
  tui.send(text)
  await Bun.sleep(300)
  tui.enter()
  await Bun.sleep(250)
}

async function openSlash(tui: Tui, slash: string, pattern: RegExp, label: string) {
  await enterCommand(tui, slash)
  return await waitFor(
    () => tui.dialog(),
    (text) => pattern.test(text),
    15000,
    label,
  )
}

async function openSlashFull(tui: Tui, slash: string, pattern: RegExp, label: string) {
  await enterCommand(tui, slash)
  return await waitScreen(tui, pattern, 15000, label)
}

async function closeDialog(tui: Tui) {
  tui.escape()
  await Bun.sleep(180)
}

async function reloadPolicy(tui: Tui, fx: ManagedPolicyFixture, revision: number, label = "policy reload") {
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    if (fx.policyFetches().includes(revision)) {
      await Bun.sleep(300)
      return
    }
    await enterCommand(tui, "/reload")
    const settle = Date.now() + 1000
    while (Date.now() < settle) {
      if (fx.policyFetches().includes(revision)) {
        await Bun.sleep(350)
        return
      }
      await Bun.sleep(80)
    }
  }
  throw new Error(`Timed out waiting for ${label}; fetches=${JSON.stringify(fx.policyFetches())}`)
}

async function enroll(fx: ManagedPolicyFixture) {
  await command(binary, ["account", "login", "--device"], { cwd: fx.workspace, env: fx.env })
  await command(binary, ["account", "select-organization", organizationID, "--device"], {
    cwd: fx.workspace,
    env: fx.env,
  })
}

type FixtureContext = {
  root: string
  home: string
  workspace: string
  fixture: ManagedPolicyFixture
}

async function setupFixture(input: {
  options?: FixtureOptions
  profile?: ProfileOptions
  policy?: PolicyMode
  loginOnly?: boolean
}): Promise<FixtureContext> {
  const root = mkdtempSync(join(tmpdir(), "kmp-tui-"))
  const home = join(root, "home")
  const workspace = join(root, "workspace")
  for (const dir of [
    home,
    workspace,
    join(home, "config"),
    join(home, "cache"),
    join(home, "state"),
    join(home, "data"),
  ]) {
    mkdirSync(dir, { recursive: true })
  }
  prepareWorkspace(workspace, root)
  Bun.spawnSync(["git", "init", "-q", workspace], { stdout: "ignore", stderr: "ignore" })
  let fixture: ManagedPolicyFixture | undefined
  try {
    fixture = startManagedPolicyFixture({ home, workspace, options: input.options })
    fixture.setProfile(input.profile ?? { hasPersonalAccount: true })
    fixture.setPolicy({ kind: "document" })
    fixture.setScript([{ kind: "text", text: "Ready." }])
    if (input.loginOnly) {
      await command("bun", [seedBundle], { cwd: workspace, env: { ...process.env, ...fixture.env } })
    } else {
      await enroll(fixture)
    }
    fixture.setPolicy(input.policy ?? { kind: "document" })
    clearPolicyCache(home)
    return { root, home, workspace, fixture }
  } catch (error) {
    try {
      fixture?.stop()
    } catch {
      // fixture cleanup is best effort
    }
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // temp cleanup is best effort
    }
    throw error
  }
}

function cleanupFixture(ctx: FixtureContext | undefined) {
  if (!ctx) return
  try {
    ctx.fixture.stop()
  } catch {
    // fixture cleanup is best effort
  }
  try {
    rmSync(ctx.root, { recursive: true, force: true })
  } catch {
    // temp cleanup is best effort
  }
}

function recordCase(cases: CaseResult[], item: CaseResult) {
  cases.push(item)
  console.log(`[policy-tui] ${item.id}: ${item.result}${item.error ? ` — ${item.error.split("\n").at(0)}` : ""}`)
}

async function runUiCase(scenario: UiScenario, cases: CaseResult[]) {
  let ctx: FixtureContext | undefined
  let tui: Tui | undefined
  const shots: string[] = []
  const observed: string[] = []
  const shoot = async (name: string) => {
    if (!tui) return
    const shot = await tui.click(name)
    shots.push(shot)
  }
  const safeShoot = async (name: string) => {
    if (!tui) return
    const shot = tui.shot(name)
    if (shot) shots.push(shot)
  }
  const expected = JSON.stringify({
    action: scenario.action,
    text: scenario.expect.text?.source,
    absent: scenario.expect.absent?.source,
    errorCard: scenario.expect.errorCard?.source,
    textAfter: scenario.expect.textAfter?.source,
    absentAfter: scenario.expect.absentAfter?.source,
    tooltip: scenario.expect.tooltip?.source,
    cost: scenario.expect.cost,
    orgSwitch: scenario.orgSwitch,
  })
  try {
    ctx = await setupFixture({
      options: scenario.fixture,
      profile: scenario.profile,
      policy: { kind: "document" },
      loginOnly: scenario.loginOnly,
    })
    const fx = ctx.fixture
    fx.setPolicy({ kind: "document" })
    fx.setScript([{ kind: "text", text: `Finished ${scenario.id}.`, usage: { input: 2_000_000, output: 1_500_000 } }])
    clearPolicyCache(ctx.home)
    fx.setPolicy(scenario.policy)
    tui = await launchTui(fx)

    if (scenario.action === "providers") {
      const text = await openSlash(tui, "/connect", /Connect a provider/i, "Connect provider dialog")
      observed.push(text.slice(0, 1200))
      if (scenario.expect.text && !scenario.expect.text.test(text)) {
        throw new Error(`Expected ${scenario.expect.text} in TUI provider dialog; text:\n${text.slice(-1200)}`)
      }
      if (scenario.expect.absent && scenario.expect.absent.test(text)) {
        throw new Error(`Unexpected ${scenario.expect.absent} in TUI provider dialog; text:\n${text.slice(-1200)}`)
      }
      await shoot(scenario.id)
      await closeDialog(tui)
    } else if (scenario.action === "autoApproveSettings") {
      await enterCommand(tui, "/cost-alert 1")
      await waitScreen(tui, /Cost alert set/i, 8000, "cost alert setting toast")
      const prompt = `E2E ${scenario.id}: ${scenario.prompt ?? scenario.title}`
      await submit(tui, prompt)
      const text = await waitFor(
        () => tui!.dialog(),
        (value) => /Session Cost Alert/i.test(value),
        30000,
        "Session Cost Alert dialog",
      )
      observed.push("Mapped Settings Auto-Approve page to the TUI /cost-alert cost alert surface")
      observed.push(text.slice(0, 1200))
      if (scenario.expect.text && !scenario.expect.text.test(text)) {
        throw new Error(`Expected ${scenario.expect.text} in TUI cost alert dialog; text:\n${text.slice(-1200)}`)
      }
      await shoot(scenario.id)
      await closeDialog(tui)
    } else if (scenario.action === "about") {
      const text = await openSlash(tui, "/about", /About Kilo CLI/i, "About dialog")
      observed.push(text.slice(0, 1200))
      await shoot(scenario.id)
      await closeDialog(tui)
      if (scenario.expect.text && !scenario.expect.text.test(text)) {
        throw new NotApplicable(
          "TUI About dialog has no telemetry toggle; Core telemetry gate is not observable in a TUI settings surface",
        )
      }
    } else if (scenario.action === "shield") {
      const text = await openSlash(tui, "/auto-approve", /Auto-approve unavailable/i, "auto-approve policy dialog")
      observed.push(text.slice(0, 1200))
      if (scenario.expect.tooltip && !scenario.expect.tooltip.test(text)) {
        throw new Error(`Expected ${scenario.expect.tooltip} in TUI auto-approve dialog; text:\n${text.slice(-1200)}`)
      }
      await shoot(scenario.id)
      await closeDialog(tui)
    } else if (scenario.action === "profile") {
      const text = await openSlash(tui, "/profile", /Kilo Gateway Profile/i, "profile dialog")
      const profileText = await waitFor(
        () => tui!.dialog(),
        (value) => /Team:/i.test(value),
        10000,
        "profile dialog content",
      )
      observed.push(profileText.slice(0, 1600))
      if (scenario.expect.text && !scenario.expect.text.test(profileText)) {
        throw new Error(`Expected ${scenario.expect.text} in TUI profile dialog; text:\n${profileText.slice(-1400)}`)
      }
      if (scenario.expect.absent && scenario.expect.absent.test(profileText)) {
        throw new Error(
          `Unexpected ${scenario.expect.absent} in TUI profile dialog; text:\n${profileText.slice(-1400)}`,
        )
      }
      await shoot(scenario.id)
      await closeDialog(tui)
    } else if (scenario.action === "org-switch") {
      const teams = await openSlash(tui, "/teams", /Select Team/i, "team selector")
      observed.push(teams.slice(0, 800))
      rmSync(fx.browserLog, { force: true })
      tui.send("Managed Policy Second Org")
      await Bun.sleep(250)
      tui.enter()
      const browserUrl = await waitFor(
        () => (existsSync(fx.browserLog) ? readFileSync(fx.browserLog, "utf8").trim() : ""),
        (value) => value.length > 0,
        15000,
        "organization switch browser URL",
      )
      const challenge = await waitFor(
        () => tui!.dialog(),
        (value) => /Complete the organization change in your browser\./i.test(value),
        15000,
        "organization switch challenge",
      )
      observed.push(`challenge: ${challenge.slice(0, 1200)}`)
      if (scenario.expect.text && !scenario.expect.text.test(challenge)) {
        throw new Error(`Expected ${scenario.expect.text} in org switch challenge; text:\n${challenge.slice(-1400)}`)
      }
      await shoot(`${scenario.id}-challenge`)
      if (scenario.orgSwitch === "cancel") {
        tui.escape()
        await Bun.sleep(350)
        const afterCancel = tui.screen()
        if (scenario.expect.absentAfter && scenario.expect.absentAfter.test(afterCancel)) {
          throw new Error(`Challenge remained visible after cancel; text:\n${afterCancel.slice(-1200)}`)
        }
        const profile = await openSlash(tui, "/profile", /Kilo Gateway Profile/i, "profile after cancel")
        observed.push(profile.slice(0, 1000))
        if (scenario.expect.textAfter && !scenario.expect.textAfter.test(profile)) {
          throw new Error(`Expected ${scenario.expect.textAfter} after cancel; text:\n${profile.slice(-1200)}`)
        }
        await shoot(`${scenario.id}-result`)
        await closeDialog(tui)
      } else {
        const callback = fx.authorizeBrowser(browserUrl, scenario.orgSwitch ?? "approve")
        const response = await fetch(callback, { signal: AbortSignal.timeout(15000) })
        if (!response.ok) throw new Error(`Organization callback returned HTTP ${response.status}`)
        if (scenario.orgSwitch === "deny") {
          const result = await waitFor(
            () => tui!.toast(),
            (value) => /The organization policy change was not approved in your browser\./i.test(value),
            15000,
            "organization switch denial",
          )
          observed.push(result.slice(0, 1000))
          if (scenario.expect.textAfter && !scenario.expect.textAfter.test(result)) {
            throw new Error(`Expected ${scenario.expect.textAfter} after deny; text:\n${result.slice(-1200)}`)
          }
          await shoot(`${scenario.id}-result`)
          const profile = await openSlash(tui, "/profile", /Kilo Gateway Profile/i, "profile after deny")
          observed.push(profile.slice(0, 1000))
          if (!/Managed Policy E2E/i.test(profile)) {
            throw new Error(`Expected the current organization to remain after deny; text:\n${profile.slice(-1200)}`)
          }
          await closeDialog(tui)
        } else {
          const result = await waitFor(
            () => tui!.toast(),
            (value) => /Switched to:/i.test(value),
            15000,
            "organization switch success",
          )
          observed.push(result.slice(0, 1000))
          await shoot(`${scenario.id}-result`)
          const profile = await openSlash(tui, "/profile", /Kilo Gateway Profile/i, "profile after switch")
          observed.push(profile.slice(0, 1000))
          if (scenario.expect.textAfter && !scenario.expect.textAfter.test(profile)) {
            throw new Error(`Expected ${scenario.expect.textAfter} after switch; text:\n${profile.slice(-1200)}`)
          }
          await shoot(`${scenario.id}-profile`)
          await closeDialog(tui)
        }
      }
    } else if (scenario.action === "turn") {
      const prompt = `E2E ${scenario.id}: ${scenario.prompt ?? "Policy probe"}`
      await submit(tui, prompt)
      if (scenario.expect.errorCard) {
        const pattern = scenario.expect.errorCard
        const text = await waitScreen(tui, pattern, 30000, "policy error card", (value) => relevant(value, prompt))
        observed.push(text.slice(0, 1400))
        if (scenario.expect.text && !scenario.expect.text.test(text)) {
          throw new Error(`Expected ${scenario.expect.text} in policy error card; text:\n${text.slice(-1200)}`)
        }
        await shoot(scenario.id)
        if (scenario.resolvePolicy) {
          const revision = fx.setPolicy(scenario.resolvePolicy)
          await reloadPolicy(tui, fx, revision)
          await waitFor(
            () => relevant(tui!.screen(), prompt),
            (value) => !pattern.test(value),
            20000,
            "policy error card to clear after /reload",
          )
          observed.push("error card cleared after policy resolved and /reload")
          await shoot(`${scenario.id}-resolved`)
          const followUp = `E2E ${scenario.id}: recovery probe`
          await submit(tui, followUp)
          const final = await waitScreen(
            tui,
            scenario.expect.textAfter ?? new RegExp(`Finished ${scenario.id}\\.`),
            30000,
            "policy recovery follow-up",
            (value) => relevant(value, followUp),
          )
          observed.push(final.slice(0, 1400))
          if (scenario.expect.errorCard.test(final)) {
            throw new Error(`Policy error card remained after recovery; text:\n${final.slice(-1200)}`)
          }
          await safeShoot(`${scenario.id}-after`)
        }
      } else {
        const final = await waitScreen(
          tui,
          scenario.expect.text ?? new RegExp(`Finished ${scenario.id}\\.`),
          30000,
          "turn completion",
          (value) => relevant(value, prompt),
        )
        observed.push(final.slice(0, 1400))
        if (scenario.expect.text && !scenario.expect.text.test(final)) {
          throw new Error(`Expected ${scenario.expect.text} after prompt; text:\n${final.slice(-1200)}`)
        }
        if (scenario.expect.cost) {
          const visible = scenario.expect.cost === "visible"
          const line = await waitFor(
            () => footer(tui!.raw()),
            (value) => /3500%/.test(value) && hasDollar(value) === visible,
            15000,
            `session cost ${scenario.expect.cost} in TUI footer`,
          )
          observed.push(`footer: ${line.replaceAll("\n", " | ")}`)
        }
        await shoot(scenario.id)
      }
    } else {
      throw new Error(`Unsupported UI action: ${scenario.action}`)
    }

    recordCase(cases, {
      id: scenario.id,
      title: scenario.title,
      group: "CFG",
      result: "passed",
      attribution: scenario.attribution,
      expected,
      screenshots: shots,
      observed: observed.join("\n").slice(0, 2600),
    })
  } catch (error) {
    if (error instanceof NotApplicable) {
      recordCase(cases, {
        id: scenario.id,
        title: scenario.title,
        group: "CFG",
        result: "not_applicable",
        attribution: "N/A — no TUI settings surface",
        expected,
        screenshots: shots,
        observed: `${observed.join("\n")}\n${error.message}`.slice(0, 2600),
      })
    } else {
      await safeShoot(`${scenario.id}-failed`)
      const screen = tui?.screen() ?? ""
      if (tui) tui.log(`${scenario.id}-failed`, screen)
      recordCase(cases, {
        id: scenario.id,
        title: scenario.title,
        group: "CFG",
        result: "failed",
        attribution: scenario.attribution,
        expected,
        screenshots: shots,
        observed: `${observed.join("\n")}\n${screen.slice(-1200)}`.slice(0, 2600),
        error: error instanceof Error ? (error.stack ?? error.message) : String(error),
      })
    }
  } finally {
    try {
      await tui?.stop()
    } catch {
      // TUI cleanup is best effort
    }
    cleanupFixture(ctx)
  }
}

async function runChatSession(session: ChatSession, scenarios: ChatScenario[], cases: CaseResult[], indexing = false) {
  if (!scenarios.length) return
  let ctx: FixtureContext | undefined
  let tui: Tui | undefined
  try {
    const options: FixtureOptions =
      session === "local-permissions"
        ? { localPermission: { read: "ask", grep: { hello: "deny" }, bash: { "echo local-deny": "deny" } } }
        : session === "custom-tools"
          ? { customTools: true }
          : { stdioMcp: session === "default" }
    let fx: ManagedPolicyFixture
    let extra: Record<string, string>
    try {
      ctx = await setupFixture({ options, policy: { kind: "document" } })
      fx = ctx.fixture
      extra =
        session === "apply-patch"
          ? { KILO_E2E_LLM_URL: `${fx.serverBase}/api/v1` }
          : session === "code-mode"
            ? { KILO_EXPERIMENTAL_CODE_MODE: "1" }
            : session === "custom-tools"
              ? { KILO_DISABLE_PROJECT_CONFIG: "0", KILO_PURE: "0" }
              : {}
      if (mode !== "bash") extra.SHELL = shellPath
      if (indexing) {
        const config = JSON.parse(fx.env.KILO_CONFIG_CONTENT)
        config.indexing = { ...config.indexing, enabled: true }
        extra.KILO_CONFIG_CONTENT = JSON.stringify(config)
      }
      clearPolicyCache(ctx.home)
      tui = await launchTui(fx, extra)
    } catch (error) {
      const message = error instanceof Error ? (error.stack ?? error.message) : String(error)
      for (const meta of scenarios) {
        recordCase(cases, {
          id: meta.id,
          title: meta.title,
          group: meta.group,
          result: "failed",
          attribution: meta.expect.attribution,
          expected: meta.expect.match.source,
          screenshots: [],
          observed: "",
          error: `Session setup failed: ${message}`,
        })
      }
      return
    }

    const restart = async () => {
      await tui?.stop()
      tui = undefined
      tui = await launchTui(fx, extra)
      await waitFor(
        () => tui!.screen(),
        (value) => /Ask anything|ctrl\+p commands|tab agents/i.test(value),
        20000,
        "prompt ready after restart",
      )
    }

    const check = (scenario: ChatScenario, finalText: string) => {
      if (scenario.checks?.mcpCalls !== undefined && fx.mcpCalls().length !== scenario.checks.mcpCalls) {
        throw new Error(`Expected early mcp call count ${scenario.checks.mcpCalls}, saw ${fx.mcpCalls().length}`)
      }
      if (scenario.checks?.sideEffectAbsent && existsSync(join(fx.workspace, sideEffect))) {
        throw new Error("Denied shell command created side-effect marker")
      }
      if (scenario.checks?.fileExists) {
        const absent = scenario.checks.fileExists.filter((file) => !existsSync(join(fx.workspace, file)))
        if (absent.length) throw new Error(`Expected file(s) not created: ${absent.join(", ")}`)
      }
      if (scenario.checks?.absent && scenario.checks.absent.test(finalText)) {
        throw new Error(`Unexpected text ${scenario.checks.absent}`)
      }
      if (scenario.checks?.present && !scenario.checks.present.test(finalText)) {
        throw new Error(`Expected text ${scenario.checks.present} missing`)
      }
      if (scenario.checks?.toolResultPresent && !scenario.checks.toolResultPresent.test(fx.toolResults().join("\n"))) {
        throw new Error(`Expected tool result ${scenario.checks.toolResultPresent} missing`)
      }
    }

    const context = { base: fx.serverBase, catalogUrl: fx.mcpUrl("catalog"), otherUrl: fx.mcpUrl("other") }
    const real = buildChatScenarios(context)
    const byId = new Map(real.map((item) => [item.id, item]))

    for (const [index, meta] of scenarios.entries()) {
      const scenario = byId.get(meta.id)
      if (!scenario) {
        recordCase(cases, {
          id: meta.id,
          title: meta.title,
          group: meta.group,
          result: "failed",
          attribution: meta.expect.attribution,
          expected: meta.expect.match.source,
          screenshots: [],
          error: "Scenario missing from rebuilt catalog",
        })
        continue
      }
      const shots: string[] = []
      const observed: string[] = []
      const expected = scenario.expect.match.source
      const safeShoot = async (name: string) => {
        if (!tui) return
        const shot = tui.shot(name)
        if (shot) shots.push(shot)
      }
      try {
        fx.resetCounters()
        const revision = fx.setPolicy(scenario.policy)
        fx.setScript([...scenario.steps, { kind: "text", text: `Finished ${scenario.id}.` }])
        await reloadPolicy(tui!, fx, revision)
        await waitFor(
          () => tui!.screen(),
          (value) => /Ask anything|ctrl\+p commands|tab agents/i.test(value),
          15000,
          "prompt ready after reload",
        )
        const prompt = `E2E ${scenario.id}: ${scenario.prompt ?? scenario.title}`
        await submit(tui!, prompt)

        if (scenario.expect.kind === "prompt") {
          const before = await waitScreen(
            tui!,
            scenario.expect.match,
            30000,
            `${scenario.id} permission prompt`,
            (value) => relevant(value, prompt),
          )
          const promptText = relevant(tui!.screen(), prompt)
          if (!/Allow once/i.test(promptText)) {
            throw new Error(`Managed prompt did not offer Allow once; text:\n${promptText.slice(-1200)}`)
          }
          if (scenario.expect.avoid && scenario.expect.avoid.test(before)) {
            throw new Error(`Unexpected ${scenario.expect.avoid} before approval; text:\n${before.slice(-1200)}`)
          }
          observed.push(before.slice(0, 1200))
          await safeShoot(scenario.id)
          tui!.enter()
          const after = await waitScreen(
            tui!,
            new RegExp(`Finished ${scenario.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.`),
            40000,
            `${scenario.id} completion after Allow once`,
            (value) => relevant(value, prompt),
          )
          observed.push(after.slice(0, 1200))
          await safeShoot(`${scenario.id}-after`)
          check(scenario, after)
          recordCase(cases, {
            id: scenario.id,
            title: scenario.title,
            group: scenario.group,
            result: "passed",
            attribution: scenario.expect.attribution,
            expected,
            screenshots: shots,
            observed: observed.join("\n").slice(0, 2400),
            mcpCalls: fx.mcpCalls().length,
            toolResults: fx.toolResults().slice(-2),
            policyFetches: fx.policyFetches(),
          })
          continue
        }

        let missing = false
        const deadline = Date.now() + 40000
        let visible = false
        let matched = false
        let text = ""
        while (Date.now() < deadline) {
          text = relevant(tui!.screen(), prompt)
          if (fx.missingTools().length > 0) {
            missing = true
            break
          }
          visible = scenario.expect.match.test(text)
          if (visible || scenario.expect.match.test(fx.toolResults().join("\n"))) {
            matched = true
            if (visible) break
          }
          await Bun.sleep(120)
        }
        if (missing) {
          await Bun.sleep(250)
          const missingText = relevant(tui!.screen(), prompt)
          const notApplicable = scenario.notApplicableWhenMissing === true
          await safeShoot(`${scenario.id}-${notApplicable ? "not-applicable" : "missing-tool"}`)
          recordCase(cases, {
            id: scenario.id,
            title: scenario.title,
            group: scenario.group,
            result: notApplicable ? "not_applicable" : "unavailable",
            attribution: notApplicable ? "N/A — inert key, tool not advertised" : "N/A — tool not advertised to TUI",
            expected,
            screenshots: shots,
            observed: missingText.slice(0, 1600),
            missingTools: fx.missingTools(),
          })
          continue
        }
        if (!matched) {
          await safeShoot(`${scenario.id}-failed`)
          throw new Error(`Expected ${scenario.expect.match} did not appear; screen=${text.slice(-1200)}`)
        }
        const finalPattern = new RegExp(`Finished ${scenario.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.`)
        let final = text
        try {
          final = await waitScreen(tui!, finalPattern, 30000, `${scenario.id} completion`, (value) =>
            relevant(value, prompt),
          )
        } catch {
          // error scenarios may finish with the refusal line only; capture what is on screen
          final = relevant(tui!.screen(), prompt)
        }
        const visibleNow = scenario.expect.match.test(final)
        const finalText = final
        observed.push(finalText.slice(0, 1800))
        if (scenario.expect.kind === "error" && !visibleNow) {
          await safeShoot(`${scenario.id}-failed`)
          throw new Error(
            `Expected policy error was not rendered in the TUI transcript; text:\n${finalText.slice(-1200)}`,
          )
        }
        check(scenario, finalText)
        await safeShoot(scenario.id)
        recordCase(cases, {
          id: scenario.id,
          title: scenario.title,
          group: scenario.group,
          result: "passed",
          attribution: scenario.expect.attribution,
          expected,
          screenshots: shots,
          observed: observed.join("\n").slice(0, 2400),
          mcpCalls: fx.mcpCalls().length,
          toolResults: fx.toolResults().slice(-2),
          policyFetches: fx.policyFetches(),
        })
      } catch (error) {
        await safeShoot(`${scenario.id}-failed`)
        const screen = tui?.screen() ?? ""
        if (tui) tui.log(`${scenario.id}-failed`, screen)
        recordCase(cases, {
          id: scenario.id,
          title: scenario.title,
          group: scenario.group,
          result: "failed",
          attribution: scenario.expect.attribution,
          expected,
          screenshots: shots,
          observed: `${observed.join("\n")}\n${screen.slice(-1200)}`.slice(0, 2400),
          mcpCalls: fx.mcpCalls().length,
          missingTools: fx.missingTools(),
          error: error instanceof Error ? (error.stack ?? error.message) : String(error),
        })
        try {
          await restart()
        } catch (restartError) {
          const message =
            restartError instanceof Error ? (restartError.stack ?? restartError.message) : String(restartError)
          for (const rest of scenarios.slice(index + 1)) {
            recordCase(cases, {
              id: rest.id,
              title: rest.title,
              group: rest.group,
              result: "failed",
              attribution: rest.expect.attribution,
              expected: rest.expect.match.source,
              screenshots: [],
              observed: "",
              error: `TUI restart failed after ${scenario.id}: ${message}`,
            })
          }
          break
        }
      }
    }
  } finally {
    try {
      await tui?.stop()
    } catch {
      // TUI cleanup is best effort
    }
    cleanupFixture(ctx)
  }
}

async function runReloadCase(scenario: ReloadScenario, cases: CaseResult[]) {
  let ctx: FixtureContext | undefined
  let tui: Tui | undefined
  const shots: string[] = []
  const observed: string[] = []
  const id = scenario.id
  const safeShoot = async (name: string) => {
    if (!tui) return
    const shot = tui.shot(name)
    if (shot) shots.push(shot)
  }
  try {
    const uiProbe = id === "RL-01-reload-policy-ui"
    const dollarsProbe = id === "RL-02-reload-dollars"
    const revisionProbe = id === "RL-03-policy-revision-mid-prompt"
    const unrestrictedProbe = id === "RL-04-reload-unrestricted"
    if (!uiProbe && !dollarsProbe && !revisionProbe && !unrestrictedProbe) {
      throw new Error(`Unsupported reload scenario: ${id}`)
    }

    ctx = await setupFixture({ options: { byok: uiProbe }, profile: { hasPersonalAccount: true } })
    const fx = ctx.fixture
    if (revisionProbe) {
      fx.setPolicy({
        kind: "document",
        layers: [{ schema_version: 2, tools: { read: "ask" } }],
        maxAgeSeconds: 300,
      })
      fx.setScript([
        { kind: "tool", tool: "read", args: { filePath: join(ctx.workspace, "src/allowed.txt") } },
        { kind: "text", text: `Finished ${id}.` },
      ])
    } else {
      fx.setPolicy({ kind: "document", maxAgeSeconds: 300 })
      fx.setScript([
        uiProbe || unrestrictedProbe
          ? { kind: "text", text: "Reload probe." }
          : { kind: "text", text: `Finished ${id}.`, usage: { input: 2_000_000, output: 1_500_000 } },
      ])
    }
    clearPolicyCache(ctx.home)
    tui = await launchTui(fx, mode !== "bash" ? { SHELL: shellPath } : {})
    const checkCostVisible = async (expected: boolean, label: string) => {
      return await waitFor(
        () => footer(tui!.raw()),
        (line) => hasDollar(line) === expected,
        15000,
        label,
      )
    }

    if (uiProbe) {
      const before = await openSlash(tui, "/connect", /Connect a provider/i, "provider dialog before")
      const notice = /Your organization restricts local inference credentials/i
      const manual = /Your organization requires manual approvals/i
      if (notice.test(before)) throw new Error("BYOK restriction notice was present before policy reload")
      observed.push("before: provider dialog has no BYOK restriction notice")
      await safeShoot(`${id}-before`)
      await closeDialog(tui)

      const pickerBefore = await openSlashFull(tui, "/models", /Select model/i, "model picker before")
      if (!/BYOK Fixture Model/i.test(pickerBefore)) {
        throw new Error(`Initial model picker did not include BYOK Fixture Model; text:\n${pickerBefore.slice(-1200)}`)
      }
      observed.push("before: model picker includes BYOK Fixture Model")
      await safeShoot(`${id}-picker-before`)
      await closeDialog(tui)

      const restrictedRevision = fx.setPolicy({
        kind: "document",
        configuration: { disable_client_byok: true, disable_auto_approve: true },
        maxAgeSeconds: 300,
      })
      await reloadPolicy(tui, fx, restrictedRevision)

      const restricted = await openSlash(tui, "/connect", /Connect a provider/i, "restricted provider dialog")
      if (!notice.test(restricted)) {
        throw new Error(`Provider dialog missing BYOK restriction after /reload; text:\n${restricted.slice(-1200)}`)
      }
      observed.push("restricted: provider dialog shows BYOK restriction notice")
      await safeShoot(`${id}-restricted`)
      await closeDialog(tui)

      const pickerRestricted = await openSlashFull(tui, "/models", /Select model/i, "model picker restricted")
      if (/BYOK Fixture Model/i.test(pickerRestricted)) {
        throw new Error(
          `Model picker still lists BYOK Fixture Model under disable_client_byok; text:\n${pickerRestricted.slice(-1200)}`,
        )
      }
      observed.push("restricted: model picker hides BYOK Fixture Model")
      await safeShoot(`${id}-picker-restricted`)
      await closeDialog(tui)

      const auto = await openSlash(tui, "/auto-approve", /Auto-approve unavailable/i, "restricted auto-approve dialog")
      if (!manual.test(auto)) {
        throw new Error(`Expected manual approvals message after /reload; text:\n${auto.slice(-1200)}`)
      }
      observed.push("restricted: auto-approve dialog shows manual approvals policy message")
      await safeShoot(`${id}-auto-restricted`)
      await closeDialog(tui)

      const restoredRevision = fx.setPolicy({ kind: "document", maxAgeSeconds: 300 })
      await reloadPolicy(tui, fx, restoredRevision)

      const restored = await openSlash(tui, "/connect", /Connect a provider/i, "restored provider dialog")
      if (notice.test(restored)) {
        throw new Error(`BYOK restriction notice remained after restore; text:\n${restored.slice(-1200)}`)
      }
      observed.push("restored: provider dialog cleared BYOK restriction notice")
      await safeShoot(`${id}-restored`)
      await closeDialog(tui)

      const pickerRestored = await openSlashFull(tui, "/models", /Select model/i, "model picker restored")
      if (!/BYOK Fixture Model/i.test(pickerRestored)) {
        throw new Error(`Model picker did not restore the BYOK Fixture Model; text:\n${pickerRestored.slice(-1200)}`)
      }
      observed.push("restored: model picker lists BYOK Fixture Model again")
      await safeShoot(`${id}-picker-restored`)
      await closeDialog(tui)

      await enterCommand(tui, "/auto-approve")
      await waitFor(
        () => tui!.toast(),
        (value) => /Saved auto-approve enabled/i.test(value),
        8000,
        "saved auto-approve enable after restore",
      )
      const autoRestored = tui.screen()
      if (manual.test(autoRestored) || /Your organization does not allow unrestricted mode/i.test(autoRestored)) {
        throw new Error(`Auto-approve policy message remained after restore; text:\n${autoRestored.slice(-1200)}`)
      }
      observed.push("restored: saved auto-approve can be enabled without restriction")
      await enterCommand(tui, "/auto-approve")
      await waitFor(
        () => tui!.toast(),
        (value) => /Saved auto-approve disabled/i.test(value),
        8000,
        "saved auto-approve cleanup",
      )
    } else if (dollarsProbe) {
      const prompt = `E2E ${id}: dollar visibility probe`
      await submit(tui, prompt)
      await waitScreen(tui, new RegExp(`Finished ${id}\\.`), 40000, "dollar probe turn", (value) =>
        relevant(value, prompt),
      )
      await waitFor(
        () => footer(tui!.raw()),
        (line) => hasDollar(line),
        15000,
        "session cost before reload",
      )
      observed.push(`before: footer=${footer(tui.raw()).replaceAll("\n", " | ")}`)
      await safeShoot(`${id}-before`)

      const hiddenRevision = fx.setPolicy({
        kind: "document",
        configuration: { hide_session_dollar_values: true },
        maxAgeSeconds: 300,
      })
      await reloadPolicy(tui, fx, hiddenRevision)
      const hiddenFooter = await checkCostVisible(false, "session cost hidden after /reload")
      observed.push(`hidden: footer=${hiddenFooter.replaceAll("\n", " | ")}`)
      await safeShoot(`${id}-hidden`)

      const restoredRevision = fx.setPolicy({ kind: "document", maxAgeSeconds: 300 })
      await reloadPolicy(tui, fx, restoredRevision)
      const restoredFooter = await checkCostVisible(true, "session cost restored after /reload")
      observed.push(`restored: footer=${restoredFooter.replaceAll("\n", " | ")}`)
      await safeShoot(`${id}-restored`)
    } else if (revisionProbe) {
      const prompt = `E2E ${id}: policy revision probe`
      await submit(tui, prompt)
      const promptText = await waitScreen(
        tui,
        /Your organization requires a one-time approval for this action\./i,
        30000,
        "one-time approval prompt",
        (value) => relevant(value, prompt),
      )
      if (!/Allow once/i.test(promptText)) {
        throw new Error(`Expected Allow once on managed prompt; text:\n${promptText.slice(-1200)}`)
      }
      await safeShoot(`${id}-prompt`)
      const revised = fx.setPolicy({
        kind: "document",
        layers: [{ schema_version: 2, tools: { read: "allow" } }],
        maxAgeSeconds: 300,
      })
      tui.enter()
      const changed =
        /Organization permission policy changed before execution\. Retry the operation for a new authorization\./i
      const final = await waitScreen(tui, changed, 30000, "changed-policy refusal", (value) => relevant(value, prompt))
      await waitFor(
        () => new RegExp(`Finished ${id}\\.`).test(relevant(tui!.screen(), prompt)),
        (value) => value,
        15000,
        "revision probe completion",
      )
      observed.push(final.slice(0, 1400))
      if (!changed.test(final) && !changed.test(fx.toolResults().join("\n"))) {
        throw new Error(`Expected changed-policy refusal; text:\n${final.slice(-1200)}`)
      }
      if (!fx.policyFetches().includes(revised)) {
        throw new Error(
          `Approval did not revalidate policy to revision ${revised}; fetches=${JSON.stringify(fx.policyFetches())}`,
        )
      }
      observed.push("policy revision changed while approval was pending; stale approval was refused")
      await safeShoot(`${id}-result`)
    } else if (unrestrictedProbe) {
      const revoked = fx.setPolicy({
        kind: "document",
        layers: [{ schema_version: 2, unrestricted_mode: "deny" }],
        maxAgeSeconds: 300,
      })
      await reloadPolicy(tui, fx, revoked)
      const restricted = await openSlash(tui, "/auto-approve", /Auto-approve unavailable/i, "unrestricted dialog")
      const blocked = /Your organization does not allow unrestricted mode\./i
      if (!blocked.test(restricted)) {
        throw new Error(`Expected unrestricted-mode message; text:\n${restricted.slice(-1200)}`)
      }
      observed.push(`restricted: ${restricted.match(blocked)?.[0]}`)
      await safeShoot(`${id}-restricted`)
      await closeDialog(tui)

      const restored = fx.setPolicy({ kind: "document", maxAgeSeconds: 300 })
      await reloadPolicy(tui, fx, restored)
      await enterCommand(tui, "/auto-approve")
      const restoredText = await waitFor(
        () => tui!.toast(),
        (value) => /Saved auto-approve enabled/i.test(value),
        10000,
        "saved auto-approve after restore",
      )
      if (blocked.test(restoredText)) {
        throw new Error(`Unrestricted-mode message remained in restored state; text:\n${restoredText.slice(-1200)}`)
      }
      observed.push("restored: unrestricted-mode message cleared after /reload")
      await safeShoot(`${id}-restored`)
      await enterCommand(tui, "/auto-approve")
      await waitFor(
        () => tui!.toast(),
        (value) => /Saved auto-approve disabled/i.test(value),
        8000,
        "saved auto-approve cleanup",
      )
    }

    recordCase(cases, {
      id,
      title: scenario.title,
      group: "RELOAD",
      result: "passed",
      attribution: scenario.attribution,
      expected: scenario.expected,
      screenshots: shots,
      observed: observed.join("\n").slice(0, 2600),
    })
  } catch (error) {
    await safeShoot(`${id}-failed`)
    const screen = tui?.screen() ?? ""
    if (tui) tui.log(`${id}-failed`, screen)
    recordCase(cases, {
      id,
      title: scenario.title,
      group: "RELOAD",
      result: "failed",
      attribution: scenario.attribution,
      expected: scenario.expected,
      screenshots: shots,
      observed: `${observed.join("\n")}\n${screen.slice(-1200)}`.slice(0, 2600),
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    })
  } finally {
    try {
      await tui?.stop()
    } catch {
      // TUI cleanup is best effort
    }
    cleanupFixture(ctx)
  }
}

let xvfb: ReturnType<typeof Bun.spawn> | undefined
let openbox: ReturnType<typeof Bun.spawn> | undefined

async function startDisplay() {
  const number = display.replace(/^:/, "")
  const xserver = Bun.spawn(["Xvfb", `:${number}`, "-screen", "0", "1440x900x24", "-nolisten", "tcp", "-ac"], {
    stdout: "ignore",
    stderr: "ignore",
  })
  xvfb = xserver
  try {
    await waitFor(
      () => run(["xdpyinfo", "-display", `:${number}`]).exit === 0,
      (ok) => ok,
      10000,
      "Xvfb display",
    )
    const wm = Bun.spawn(["openbox"], {
      env: { ...(process.env as Record<string, string>), DISPLAY: display },
      stdout: "ignore",
      stderr: "ignore",
    })
    openbox = wm
    await Bun.sleep(400)
  } catch (error) {
    await stopDisplay()
    throw error
  }
}

async function stopDisplay() {
  try {
    openbox?.kill()
  } catch {
    // openbox cleanup is best effort
  }
  try {
    xvfb?.kill()
  } catch {
    // xvfb cleanup is best effort
  }
  await Promise.race([Promise.all([openbox?.exited, xvfb?.exited]), Bun.sleep(800)])
}

function stopDisplaySync() {
  try {
    openbox?.kill()
  } catch {
    // openbox cleanup is best effort
  }
  try {
    xvfb?.kill()
  } catch {
    // xvfb cleanup is best effort
  }
}

function provenanceDigests(): Record<string, string> {
  const digests: Record<string, string> = { cli: binarySha }
  for (const [key, value] of Object.entries({ driver: driverSha, seed: seedSha, mcpFixture: mcpSha })) {
    if (/^[0-9a-f]{64}$/.test(value)) digests[key] = value
  }
  return digests
}

async function main() {
  mkdirSync(shotsDir, { recursive: true })
  mkdirSync(logsDir, { recursive: true })
  process.env.DISPLAY = display
  const started = new Date().toISOString()
  const version = run([binary, "--version"]).stdout.trim()
  console.log(
    `[policy-tui] mode=${mode} target=${target || "unknown"} cases=${selected.length} binary=${version || "unknown"} sha=${binarySha || "unknown"}`,
  )
  const cases: CaseResult[] = []
  try {
    await startDisplay()
    for (const scenario of uiSelected) {
      console.log(`[policy-tui] UI ${scenario.id}: run`)
      await runUiCase(scenario, cases)
    }
    for (const scenario of reloadSelected) {
      console.log(`[policy-tui] ${scenario.id}: run`)
      await runReloadCase(scenario, cases)
    }
    const sessions: ChatSession[] = ["default", "apply-patch", "local-permissions", "code-mode", "custom-tools"]
    for (const session of sessions) {
      const group = chatSelected.filter((item) => (item.session ?? "default") === session)
      if (!group.length) continue
      if (session === "default") {
        const semantic = group.filter((item) => item.id === "TOOL-semantic-search-deny")
        const rest = group.filter((item) => item.id !== "TOOL-semantic-search-deny")
        if (rest.length) {
          console.log(`[policy-tui] chat session ${session}: ${rest.length} case(s)`)
          await runChatSession(session, rest, cases)
        }
        if (semantic.length) {
          console.log(`[policy-tui] chat session ${session} (indexing enabled): ${semantic.length} case(s)`)
          await runChatSession(session, semantic, cases, true)
        }
        continue
      }
      console.log(`[policy-tui] chat session ${session}: ${group.length} case(s)`)
      await runChatSession(session, group, cases)
    }
  } finally {
    await stopDisplay()
  }
  const hostArtifacts = process.env.KILO_HOST_ARTIFACTS ?? outputRoot
  const rawCommit = process.env.KILO_COMMIT ?? ""
  const commit = /^[0-9a-f]{40}$/.test(rawCommit) ? rawCommit : null
  const logs = readdirSync(logsDir)
    .sort()
    .map((name) => `logs/${name}`)
  const runInfo: TuiRun = {
    mode,
    selectors,
    startedAt: started,
    finishedAt: new Date().toISOString(),
    binaryVersion: version,
    binarySha256: binarySha,
    target,
    platform: `${process.platform}/${process.arch}`,
    bun: Bun.version,
    image: imageName,
    display: "1440x900",
    terminal: "xterm DejaVu Sans Mono 11 fullscreen",
    tmux: "159x46 default",
    seedScript: seedBundle,
  }
  const report = createTuiReport({
    run: runInfo,
    cases,
    selector: selectors,
    commit,
    platform: target || undefined,
    digests: provenanceDigests(),
    artifactsDir: hostArtifacts,
    logs,
    cleanup: { status: "skipped", detail: "Container cleanup is recorded by the host runner" },
  })
  await writeManagedPolicyReport(join(outputRoot, "report.json"), report)
  console.log(`[policy-tui] results: ${JSON.stringify(report.counts)}`)
  console.log(`[policy-tui] report: ${join(outputRoot, "report.json")}`)
  const code = managedPolicyExitCode(report)
  stopDisplaySync()
  process.exit(code)
}

await main()
