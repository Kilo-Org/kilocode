import { createHash } from "node:crypto"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { downloadAndUnzipVSCode, resolveCliArgsFromVSCodeExecutablePath } from "@vscode/test-electron"
import { chromium, type Browser, type Frame, type Locator, type Page } from "playwright-core"
import { verify } from "../../script/verify-vsix"
import { organizationID, sideEffect, startManagedPolicyFixture, type ManagedPolicyFixture } from "./fixture"
import { buildChatScenarios, buildUiScenarios, type ChatScenario, type UiScenario } from "./scenarios"

const packageRoot = resolve(import.meta.dir, "../..")
const repositoryRoot = resolve(packageRoot, "../..")
const outputRoot = resolve(process.env.KILO_MANAGED_POLICY_E2E_OUTPUT ?? join(tmpdir(), "kilo-managed-policy-e2e"))
const vsix = join(outputRoot, "kilo-code-managed-policy.vsix")
const binary = join(packageRoot, "bin", process.platform === "win32" ? "kilo.exe" : "kilo")
const entry = `extension/bin/${process.platform === "win32" ? "kilo.exe" : "kilo"}`

type CommandResult = { exit: number; stdout: string; stderr: string }

class Blocking extends Error {}

type CaseResult = {
  id: string
  title: string
  group: string
  result: "passed" | "failed" | "blocked"
  attribution: string
  expected: string
  screenshots: string[]
  observed?: string
  mcpCalls?: number
  missingTools?: string[]
  toolResults?: string[]
  policyFetches?: number[]
  renderGap?: boolean
  error?: string
}

async function bounded<T>(promise: Promise<T>, milliseconds: number, fallback: T) {
  return Promise.race([promise, Bun.sleep(milliseconds).then(() => fallback)])
}

async function command(
  executable: string,
  args: string[],
  options: { cwd?: string; env?: Record<string, string | undefined>; allowFailure?: boolean } = {},
): Promise<CommandResult> {
  const child = Bun.spawn([executable, ...args], {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [exit, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  if (exit !== 0 && !options.allowFailure) {
    throw new Error(`${executable} ${args.join(" ")} exited ${exit}\n${stdout}\n${stderr}`)
  }
  return { exit, stdout, stderr }
}

async function port() {
  const server = createServer()
  await new Promise<void>((resolvePromise, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolvePromise)
  })
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Could not allocate a VS Code debugging port")
  await new Promise<void>((resolvePromise, reject) =>
    server.close((error) => (error ? reject(error) : resolvePromise())),
  )
  return address.port
}

async function connect(debuggingPort: number) {
  const deadline = Date.now() + 60_000
  let last: unknown
  while (Date.now() < deadline) {
    try {
      return await chromium.connectOverCDP(`http://127.0.0.1:${debuggingPort}`)
    } catch (error) {
      last = error
      await Bun.sleep(250)
    }
  }
  throw new Error(`Could not connect to VS Code debugging port: ${String(last)}`)
}

async function workbench(browser: Browser) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    for (const context of browser.contexts()) {
      for (const page of context.pages()) {
        if (await page.locator(".monaco-workbench").count()) return page
      }
    }
    await Bun.sleep(100)
  }
  throw new Error("VS Code workbench did not open")
}

function frames(browser: Browser) {
  return browser.contexts().flatMap((context) => context.pages().flatMap((page) => page.frames()))
}

async function chat(browser: Browser, timeout = 20_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    for (const frame of frames(browser)) {
      const direct = frame.locator("textarea.prompt-input")
      if (
        await bounded(
          direct.count().catch(() => 0),
          500,
          0,
        )
      ) {
        return { prompt: direct, body: frame.locator("body"), frame }
      }
      const nestedFrame = frame.locator("iframe").first().contentFrame()
      const nested = nestedFrame.locator("textarea.prompt-input")
      if (
        await bounded(
          nested.count().catch(() => 0),
          500,
          0,
        )
      ) {
        return { prompt: nested, body: nestedFrame.locator("body") }
      }
    }
    await Bun.sleep(200)
  }
  throw new Error("Kilo chat webview did not expose its prompt input")
}

async function openKilo(page: Page) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const clicked = await bounded(
      page
        .evaluate(() => {
          const selectors = [
            '.activitybar [aria-label^="Kilo Code"]',
            '[id="workbench.view.extension.kilo-code-ActivityBar"]',
          ]
          const element = selectors.map((selector) => document.querySelector<HTMLElement>(selector)).find(Boolean)
          element?.click()
          return Boolean(element)
        })
        .catch(() => false),
      2_000,
      false,
    )
    if (clicked) return
    await Bun.sleep(200)
  }
  const labels = await page
    .locator(".activitybar [aria-label]")
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("aria-label")).filter((label): label is string => Boolean(label)),
    )
  throw new Error(`Could not find the Kilo Code activity bar item; labels: ${labels.join(", ")}`)
}

async function completeOnboarding(body: Locator) {
  const ready = Date.now() + 15_000
  let initial = ""
  while (Date.now() < ready && !initial) {
    initial = await bounded(
      body.innerText().catch(() => ""),
      1_000,
      "",
    )
    if (!initial) await Bun.sleep(100)
  }
  if (!initial) throw new Error("Kilo webview remained empty during onboarding")
  if (!initial.includes("Welcome to Kilo")) return
  const clicked = await bounded(
    body
      .evaluate((element) => {
        const choice = [...element.querySelectorAll<HTMLButtonElement>("button.work-style-mode")].find((button) =>
          button.textContent?.includes("High autonomy"),
        )
        choice?.click()
        return Boolean(choice)
      })
      .catch(() => false),
    2_000,
    false,
  )
  if (!clicked) throw new Error("Kilo high-autonomy onboarding option was not rendered")
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    const text = await bounded(
      body.innerText().catch(() => ""),
      500,
      "",
    )
    if (!text.includes("Welcome to Kilo")) return
    await Bun.sleep(100)
  }
  throw new Error("Kilo onboarding did not close after selecting high autonomy")
}

async function waitForConnectedPrompt(prompt: Locator) {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    const disabled = await bounded(
      prompt.getAttribute("aria-disabled").catch(() => "true"),
      500,
      "true",
    )
    if (disabled === "false") return
    await Bun.sleep(100)
  }
  throw new Error("Kilo prompt did not connect to the packaged Core server")
}

async function waitForModel(body: Locator) {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    const ready = await bounded(
      body
        .evaluate((element) =>
          [...element.querySelectorAll<HTMLButtonElement>('button[aria-label^="Select model:"]')].some(
            (button) => !button.disabled && button.getAttribute("aria-label")?.includes("No providers") === false,
          ),
        )
        .catch(() => false),
      1_000,
      false,
    )
    if (ready) return
    await Bun.sleep(100)
  }
  throw new Error("Kilo did not load the local fixture model")
}

async function bodyText(body: Locator) {
  return await bounded(
    body.innerText().catch(() => ""),
    1_500,
    "",
  )
}

async function waitForText(body: Locator, match: RegExp, timeout = 30_000, after?: string) {
  const deadline = Date.now() + timeout
  let latest = ""
  while (Date.now() < deadline) {
    const full = await bodyText(body)
    const index = after ? full.lastIndexOf(after) : -1
    latest = index >= 0 ? full.slice(index) : full
    if (match.test(latest)) return latest
    await Bun.sleep(200)
  }
  throw new Error(`Timed out waiting for ${match}; latest text:\n${latest.slice(-1500)}`)
}

async function sendPrompt(prompt: Locator, body: Locator, text: string) {
  await waitForConnectedPrompt(prompt)
  await prompt.fill("")
  await prompt.pressSequentially(text)
  await prompt.press("Enter")
  await Bun.sleep(400)
  const pending = await bounded(
    prompt.inputValue().catch(() => ""),
    1_000,
    "",
  )
  if (!pending) return
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    const sent = await bounded(
      body
        .evaluate((element) => {
          const button = element.querySelector<HTMLButtonElement>(
            '.prompt-input-hint-pinned button[aria-label^="Send"]:not([disabled])',
          )
          button?.click()
          return Boolean(button)
        })
        .catch(() => false),
      1_000,
      false,
    )
    if (sent) return
    await Bun.sleep(100)
  }
  throw new Error("Kilo send button did not become available")
}

async function clickButton(body: Locator, pattern: string) {
  return await bounded(
    body
      .evaluate((element, source) => {
        const re = new RegExp(source, "i")
        const buttons = [...element.querySelectorAll<HTMLButtonElement>("button")]
        const target = buttons.find((button) => re.test((button.textContent ?? "").trim()))
        target?.click()
        return Boolean(target)
      }, pattern)
      .catch(() => false),
    2_000,
    false,
  )
}

async function stop(process: Bun.Subprocess, browser: Browser | undefined) {
  if (process.exitCode === null) {
    process.kill("SIGTERM")
    await Promise.race([process.exited, Bun.sleep(5_000)])
    if (process.exitCode === null) process.kill("SIGKILL")
  }
  if (browser) await Promise.race([browser.close().catch(() => undefined), Bun.sleep(2_000)])
}

function writeSettings(userData: string) {
  writeFileSync(
    join(userData, "User", "settings.json"),
    JSON.stringify({
      "workbench.startupEditor": "none",
      "security.workspace.trust.enabled": false,
      "telemetry.telemetryLevel": "off",
      "kilo-code.new.providerID": "kilo",
      "kilo-code.new.modelID": "kilo-auto/free",
      "kilo-code.new.agentWorkStyle": "autonomous",
      "kilo-code.new.autoApprove.enabled": false,
    }),
  )
}

function prepareWorkspace(workspace: string, root: string) {
  for (const dir of ["src", "src/nested", "secrets", "notes", "docs", ".kilo", "notebooks"]) {
    mkdirSync(join(workspace, dir), { recursive: true })
  }
  mkdirSync(join(root, "outside"), { recursive: true })
  const files: Record<string, string> = {
    "src/allowed.txt": "hello from allowed\n",
    "src/nested/deep.txt": "deep file\n",
    "secrets/token.txt": "TOP_SECRET_TOKEN\n",
    "notes/ask.txt": "please ask first\n",
    "docs/guide.md": "old docs content\n",
    "docs/private.md": "private docs\n",
    "hello.txt": "hello\n",
    ".env": "SECRET=1\n",
    "notebooks/demo.ipynb": JSON.stringify({ cells: [], metadata: {}, nbformat: 4, nbformat_minor: 5 }, null, 2),
  }
  for (const [name, content] of Object.entries(files)) writeFileSync(join(workspace, name), content)
  Bun.spawnSync(["git", "init", "-q", workspace], { stdout: "ignore", stderr: "ignore" })
  writeFileSync(join(root, "outside", "outside.txt"), "outside workspace file\n")
  try {
    symlinkSync(join(workspace, "secrets", "token.txt"), join(workspace, "src", "link-secret.txt"))
  } catch {
    // fixture symlink is optional
  }
}

function launch(input: {
  executable: string
  workspace: string
  userData: string
  extensions: string
  debug: number
  env: Record<string, string>
}) {
  const editor = Bun.spawn(
    [
      input.executable,
      input.workspace,
      "--new-window",
      "--skip-welcome",
      "--skip-release-notes",
      "--disable-updates",
      "--disable-workspace-trust",
      "--force-disable-user-env",
      "--use-inmemory-secretstorage",
      "--use-mock-keychain",
      "--password-store=basic",
      "--locale=en",
      `--user-data-dir=${input.userData}`,
      `--extensions-dir=${input.extensions}`,
      `--remote-debugging-port=${input.debug}`,
    ],
    {
      cwd: input.workspace,
      env: { ...process.env, ...input.env },
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  return {
    editor,
    stdout: new Response(editor.stdout).text(),
    stderr: new Response(editor.stderr).text(),
  }
}

async function enroll(fixture: ManagedPolicyFixture, workspace: string) {
  await command(binary, ["account", "login", "--device"], { cwd: workspace, env: fixture.env })
  await command(binary, ["account", "select-organization", organizationID, "--device"], {
    cwd: workspace,
    env: fixture.env,
  })
  await Bun.sleep(1_200)
}

async function openCommand(page: Page, label: string) {
  const result = await page
    .evaluate((name) => {
      const nodes = [
        ...document.querySelectorAll<HTMLElement>(
          ".monaco-workbench .pane-header [aria-label], .monaco-workbench .pane-header [title]",
        ),
      ]
      const labels = nodes
        .map((node) => (node.getAttribute("aria-label") ?? node.getAttribute("title") ?? "").trim())
        .filter(Boolean)
      const target = nodes.find((node) => {
        const value = (node.getAttribute("aria-label") ?? node.getAttribute("title") ?? "").trim()
        return value === name || value === `Kilo Code: ${name}`
      })
      if (!target) return { ok: false, labels }
      target.click()
      return { ok: true, labels }
    }, label)
    .catch((error) => ({ ok: false, labels: [String(error)] }))
  if (!result.ok) throw new Error(`Could not click ${label} pane action; labels: ${result.labels.join(", ")}`)
  await Bun.sleep(600)
}

async function findFrame(browser: Browser, match: RegExp, timeout = 20_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    for (const frame of frames(browser)) {
      if (!frame.url().includes("vscode-webview")) continue
      const text = await bounded(
        frame
          .locator("body")
          .innerText()
          .catch(() => ""),
        400,
        "",
      )
      if (match.test(text)) return frame
    }
    await Bun.sleep(200)
  }
  const details = await Promise.all(
    frames(browser)
      .filter((frame) => frame.url().includes("vscode-webview"))
      .map(async (frame) => ({
        url: frame.url(),
        text: (
          await bounded(
            frame
              .locator("body")
              .innerText()
              .catch(() => ""),
            400,
            "",
          )
        ).slice(0, 160),
      })),
  )
  throw new Error(`No frame matched ${match}: ${JSON.stringify(details)}`)
}

async function clickTab(frame: Frame, match: RegExp) {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    try {
      const clicked = await frame.evaluate((source) => {
        const re = new RegExp(source, "i")
        const nodes = [...document.querySelectorAll<HTMLElement>('[role="tab"], button, [role="button"], [aria-label]')]
        const target = nodes.find((node) => {
          const aria = (node.getAttribute("aria-label") ?? "").trim()
          const text = (node.textContent ?? "").trim()
          return re.test(aria) || re.test(text)
        })
        target?.click()
        return Boolean(target)
      }, match.source)
      if (clicked) return
    } catch {
      // wait for the settings webview to finish loading
    }
    await Bun.sleep(150)
  }
  throw new Error(`Could not click tab matching ${match}`)
}

// eslint-disable-next-line complexity
async function runUiScenario(scenario: UiScenario, executable: string, extensions: string): Promise<CaseResult> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), `kmp-ui-${scenario.id.slice(0, 8).toLowerCase()}-`)))
  const home = join(root, "home")
  const workspace = join(root, "workspace")
  const userData = join(root, "user-data")
  for (const path of [
    home,
    workspace,
    userData,
    join(userData, "User"),
    join(home, "config"),
    join(home, "cache"),
    join(home, "state"),
    join(home, "data"),
  ]) {
    mkdirSync(path, { recursive: true })
  }
  prepareWorkspace(workspace, root)
  writeSettings(userData)
  const fixture = startManagedPolicyFixture({ home, workspace })
  fixture.setProfile(scenario.profile ?? { hasPersonalAccount: true })
  fixture.setPolicy({ kind: "document" })
  fixture.setScript([
    {
      kind: "text",
      text: `Finished ${scenario.id}.`,
      usage: { input: 2_000_000, output: 1_500_000 },
    },
  ])
  const debug = await port()
  const shots: string[] = []
  const observed: string[] = []
  let browser: Browser | undefined
  let page: Page | undefined
  let editor: Bun.Subprocess | undefined
  let stdoutPromise: Promise<string> | undefined
  let stderrPromise: Promise<string> | undefined
  const shoot = async (suffix: string) => {
    const file = join(outputRoot, `${scenario.id}${suffix}.png`)
    await page?.screenshot({ path: file, animations: "disabled" }).catch(() => undefined)
    if (existsSync(file)) shots.push(file)
  }
  try {
    console.log(`[policy-e2e] ${scenario.id}: enroll`)
    await enroll(fixture, workspace)
    fixture.setPolicy(scenario.policy)
    await Bun.sleep(1_300)
    const launched = launch({ executable, workspace, userData, extensions, debug, env: fixture.env })
    editor = launched.editor
    stdoutPromise = launched.stdout
    stderrPromise = launched.stderr
    browser = await connect(debug)
    page = await workbench(browser)
    let chatTarget: Awaited<ReturnType<typeof chat>> | undefined
    let chatError: unknown
    for (let attempt = 0; attempt < 3 && !chatTarget; attempt += 1) {
      await openKilo(page)
      try {
        chatTarget = await chat(browser)
      } catch (error) {
        chatError = error
        await openKilo(page)
        await Bun.sleep(500)
      }
    }
    if (!chatTarget) throw chatError
    if (scenario.action !== "profile") {
      await completeOnboarding(chatTarget.body)
      await waitForConnectedPrompt(chatTarget.prompt)
    }

    if (scenario.action === "shield") {
      if (scenario.policy.kind === "document") await waitForModel(chatTarget.body)
      const button = chatTarget.body.locator("button.prompt-status-button").first()
      await button.waitFor({ state: "attached", timeout: 15_000 })
      const label = await bounded(
        button.getAttribute("aria-label").catch(() => ""),
        1_000,
        "",
      )
      observed.push(`aria-label: ${label}`)
      const visible = await bounded(
        button.isVisible().catch(() => false),
        1_000,
        false,
      )
      if (visible) {
        await button.hover({ force: true, timeout: 5_000 }).catch(() => undefined)
      } else {
        const more = chatTarget.body.locator("button.prompt-more-button").first()
        await more.click({ timeout: 5_000 }).catch(() => undefined)
      }
      if (scenario.expect.tooltip) {
        const deadline = Date.now() + 10_000
        let text = ""
        while (Date.now() < deadline) {
          text = await bodyText(chatTarget.body)
          if (scenario.expect.tooltip.test(text)) break
          await Bun.sleep(150)
        }
        const matched = text.match(scenario.expect.tooltip)?.[0]
        observed.push(`tooltip: ${matched ?? text.slice(-400)}`)
        if (!matched && !scenario.expect.tooltip.test(label)) {
          throw new Error(`Tooltip ${scenario.expect.tooltip} not found; aria-label=${label}; body=${text.slice(-600)}`)
        }
      }
      await shoot("")
    } else if (
      scenario.action === "providers" ||
      scenario.action === "autoApproveSettings" ||
      scenario.action === "about"
    ) {
      await openCommand(page, "Settings")
      const settings = await findFrame(browser, /Auto Approve|About Kilo Code|Providers/i)
      const tab =
        scenario.action === "providers"
          ? /^Providers$/i
          : scenario.action === "autoApproveSettings"
            ? /^Auto[- ]Approve$/i
            : /^About Kilo Code$/i
      await clickTab(settings, tab)
      await Bun.sleep(700)
      const text = await settings.locator("body").innerText()
      observed.push(text.slice(0, 1200))
      if (scenario.expect.text && !scenario.expect.text.test(text)) {
        throw new Error(`Expected ${scenario.expect.text} in settings frame; text:\n${text.slice(0, 1500)}`)
      }
      await shoot("")
    } else if (scenario.action === "profile") {
      await openCommand(page, "Profile")
      const profile = await findFrame(browser, /ORGANIZATION POLICY|Personal Account/i)
      const text = await profile.locator("body").innerText()
      observed.push(text.slice(0, 1500))
      if (scenario.expect.text && !scenario.expect.text.test(text)) {
        throw new Error(`Expected ${scenario.expect.text} in profile; text:\n${text.slice(0, 1500)}`)
      }
      if (scenario.expect.absent && scenario.expect.absent.test(text)) {
        throw new Error(`Unexpected ${scenario.expect.absent} in profile; text:\n${text.slice(0, 1500)}`)
      }
      await shoot("")
    } else if (scenario.action === "turn") {
      if (scenario.expect.cost) await waitForModel(chatTarget.body)
      const text = scenario.prompt ?? "Policy probe"
      await sendPrompt(chatTarget.prompt, chatTarget.body, `E2E ${scenario.id}: ${text}`)
      const after = await waitForText(
        chatTarget.body,
        scenario.expect.text ?? new RegExp(`Finished ${scenario.id}\\.`),
        40_000,
        `E2E ${scenario.id}:`,
      )
      observed.push(after.slice(-800))
      if (scenario.expect.text && !scenario.expect.text.test(after)) {
        throw new Error(`Expected ${scenario.expect.text} after prompt; text:\n${after.slice(-1200)}`)
      }
      if (scenario.expect.cost) {
        let stats = ""
        const statsDeadline = Date.now() + 15_000
        while (Date.now() < statsDeadline) {
          stats = await bounded(
            chatTarget.body
              .evaluate((element) => {
                const node = element.querySelector('[data-slot="task-header-stats"]')
                return node ? (node.textContent ?? "") : ""
              })
              .catch(() => ""),
            1_200,
            "",
          )
          if (stats.trim()) break
          await Bun.sleep(200)
        }
        observed.push(`task-header-stats: ${stats}`)
        const hasDollar = /\$\s?\d/.test(stats)
        if (scenario.expect.cost === "visible" && !hasDollar) {
          throw new Blocking(`No visible dollar control in mock backend; stats=${JSON.stringify(stats)}`)
        }
        if (scenario.expect.cost === "hidden" && hasDollar) {
          throw new Error(`Expected hidden dollar cost in task header; stats=${JSON.stringify(stats)}`)
        }
      }
      await shoot("")
    }
    return {
      id: scenario.id,
      title: scenario.title,
      group: "CFG",
      result: "passed",
      attribution: scenario.attribution,
      expected: JSON.stringify({
        text: scenario.expect.text?.source,
        absent: scenario.expect.absent?.source,
        tooltip: scenario.expect.tooltip?.source,
        cost: scenario.expect.cost,
      }),
      screenshots: shots,
      observed: observed.join("\n").slice(0, 2500),
    }
  } catch (error) {
    await shoot("-failed")
    return {
      id: scenario.id,
      title: scenario.title,
      group: "CFG",
      result: error instanceof Blocking ? "blocked" : "failed",
      attribution: scenario.attribution,
      expected: JSON.stringify({
        text: scenario.expect.text?.source,
        absent: scenario.expect.absent?.source,
        tooltip: scenario.expect.tooltip?.source,
        cost: scenario.expect.cost,
      }),
      screenshots: shots,
      observed: observed.join("\n").slice(0, 2500),
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    }
  } finally {
    if (editor) await stop(editor, browser)
    const [stdout, stderr] = await Promise.all([
      Promise.race([stdoutPromise ?? "", Bun.sleep(2_000).then(() => "")]),
      Promise.race([stderrPromise ?? "", Bun.sleep(2_000).then(() => "")]),
    ])
    writeFileSync(join(outputRoot, `${scenario.id}.log`), `${stdout}\n${stderr}`)
    const logs = join(userData, "logs")
    if (existsSync(logs)) cpSync(logs, join(outputRoot, `${scenario.id}-vscode-logs`), { recursive: true, force: true })
    await command(binary, ["account", "logout"], { cwd: workspace, env: fixture.env, allowFailure: true })
    fixture.stop()
    rmSync(root, { recursive: true, force: true })
  }
}

function matches(selector: string | undefined, id: string, group?: string) {
  if (!selector) return true
  return selector
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .some((entry) => entry === id || (group && entry === group) || id.startsWith(`${entry}-`) || id.startsWith(entry))
}

// eslint-disable-next-line complexity
async function runChatScenarios(
  build: (context: { base: string; catalogUrl: string; otherUrl: string }) => ChatScenario[],
  only: string | undefined,
  executable: string,
  extensions: string,
): Promise<CaseResult[]> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "kmp-chat-")))
  const home = join(root, "home")
  const workspace = join(root, "workspace")
  const userData = join(root, "user-data")
  for (const path of [
    home,
    workspace,
    userData,
    join(userData, "User"),
    join(home, "config"),
    join(home, "cache"),
    join(home, "state"),
    join(home, "data"),
  ]) {
    mkdirSync(path, { recursive: true })
  }
  prepareWorkspace(workspace, root)
  writeSettings(userData)
  const fixture = startManagedPolicyFixture({ home, workspace })
  const scenarios = build({
    base: fixture.serverBase,
    catalogUrl: fixture.mcpUrl("catalog"),
    otherUrl: fixture.mcpUrl("other"),
  }).filter((scenario) => matches(only, scenario.id, scenario.group))
  if (!scenarios.length) {
    fixture.stop()
    rmSync(root, { recursive: true, force: true })
    return []
  }
  fixture.setPolicy({ kind: "document" })
  fixture.setScript([{ kind: "text", text: "Ready." }])
  const debug = await port()
  let browser: Browser | undefined
  let page: Page | undefined
  let editor: Bun.Subprocess | undefined
  let stdoutPromise: Promise<string> | undefined
  let stderrPromise: Promise<string> | undefined
  const results: CaseResult[] = []
  const shoot = async (name: string) => {
    const file = join(outputRoot, `${name}.png`)
    await page?.screenshot({ path: file, animations: "disabled" }).catch(() => undefined)
    return existsSync(file) ? file : undefined
  }
  try {
    console.log(`[policy-e2e] chat matrix: enroll`)
    await enroll(fixture, workspace)
    const launched = launch({ executable, workspace, userData, extensions, debug, env: fixture.env })
    editor = launched.editor
    stdoutPromise = launched.stdout
    stderrPromise = launched.stderr
    browser = await connect(debug)
    page = await workbench(browser)
    let chatTarget: Awaited<ReturnType<typeof chat>> | undefined
    let chatError: unknown
    for (let attempt = 0; attempt < 3 && !chatTarget; attempt += 1) {
      await openKilo(page)
      try {
        chatTarget = await chat(browser)
      } catch (error) {
        chatError = error
        await openKilo(page)
        await Bun.sleep(500)
      }
    }
    if (!chatTarget) throw chatError
    await completeOnboarding(chatTarget.body)
    await waitForConnectedPrompt(chatTarget.prompt)
    await waitForModel(chatTarget.body)
    await Bun.sleep(2_000)

    for (const scenario of scenarios) {
      console.log(`[policy-e2e] chat ${scenario.id}: run`)
      const expectText = scenario.expect.match.source
      fixture.resetCounters()
      fixture.setPolicy(scenario.policy)
      fixture.setScript([...scenario.steps, { kind: "text", text: `Finished ${scenario.id}.` }])
      await Bun.sleep(1_300)
      const shots: string[] = []
      let result: CaseResult
      try {
        await waitForConnectedPrompt(chatTarget.prompt)
        const prompt = `E2E ${scenario.id}: ${scenario.prompt ?? scenario.title}`
        await sendPrompt(chatTarget.prompt, chatTarget.body, prompt)
        if (scenario.expect.kind === "prompt") {
          let after = ""
          const deadline = Date.now() + 30_000
          let clicked = false
          while (Date.now() < deadline) {
            const full = await bodyText(chatTarget.body)
            const index = full.lastIndexOf(prompt)
            after = index >= 0 ? full.slice(index) : full
            if (scenario.expect.match.test(after)) {
              const hasAllow = await bounded(
                chatTarget.body.evaluate((element) =>
                  [...element.querySelectorAll("button")].some((button) =>
                    /allow once/i.test(button.textContent ?? ""),
                  ),
                ),
                800,
                false,
              )
              if (hasAllow) {
                const shot = await shoot(scenario.id)
                if (shot) shots.push(shot)
                clicked = await clickButton(chatTarget.body, "^Allow once$")
                if (!clicked) throw new Error("Allow once button was not clickable")
                break
              }
            }
            await Bun.sleep(200)
          }
          if (!clicked) throw new Error(`Permission prompt did not appear; latest text:\n${after.slice(-1200)}`)
          const afterText = await waitForText(chatTarget.body, new RegExp(`Finished ${scenario.id}\\.`), 40_000, prompt)
          const afterShot = await shoot(`${scenario.id}-after`)
          if (afterShot) shots.push(afterShot)
          result = {
            id: scenario.id,
            title: scenario.title,
            group: scenario.group,
            result: "passed",
            attribution: scenario.expect.attribution,
            expected: expectText,
            screenshots: shots,
            observed: afterText.slice(-1000),
            mcpCalls: fixture.mcpCalls().length,
          }
        } else {
          const deadline = Date.now() + 35_000
          let after = ""
          let matched = false
          let visible = false
          let missing = false
          while (Date.now() < deadline) {
            const full = await bodyText(chatTarget.body)
            const index = full.lastIndexOf(prompt)
            after = index >= 0 ? full.slice(index) : full
            if (after.includes("[E2E_NOT_AVAILABLE:")) {
              missing = true
              break
            }
            visible = scenario.expect.match.test(after)
            if (visible || scenario.expect.match.test(fixture.toolResults().join("\n"))) {
              matched = true
              break
            }
            await Bun.sleep(200)
          }
          if (missing) {
            const shot = await shoot(`${scenario.id}-missing-tool`)
            if (shot) shots.push(shot)
            result = {
              id: scenario.id,
              title: scenario.title,
              group: scenario.group,
              result: "blocked",
              attribution: scenario.expect.attribution,
              expected: expectText,
              screenshots: shots,
              observed: after.slice(0, 800),
              missingTools: fixture.missingTools(),
              error: "Requested tool is not available in this session",
            }
          } else if (!matched) {
            const shot = await shoot(`${scenario.id}-failed`)
            if (shot) shots.push(shot)
            result = {
              id: scenario.id,
              title: scenario.title,
              group: scenario.group,
              result: "failed",
              attribution: scenario.expect.attribution,
              expected: expectText,
              screenshots: shots,
              observed: after.slice(-1200),
              missingTools: fixture.missingTools(),
              error: `Expected ${scenario.expect.match} did not appear`,
            }
          } else {
            await waitForText(chatTarget.body, new RegExp(`Finished ${scenario.id}\\.`), 25_000, prompt).catch(
              () => undefined,
            )
            const finalFull = await bodyText(chatTarget.body)
            const finalIndex = finalFull.lastIndexOf(prompt)
            const finalAfter = finalIndex >= 0 ? finalFull.slice(finalIndex) : finalFull
            const visibleNow = scenario.expect.match.test(finalAfter)
            const shot = await shoot(scenario.id)
            if (shot) shots.push(shot)
            result = {
              id: scenario.id,
              title: scenario.title,
              group: scenario.group,
              result: "passed",
              attribution: scenario.expect.attribution,
              expected: expectText,
              screenshots: shots,
              observed: finalAfter.slice(-1200),
              mcpCalls: fixture.mcpCalls().length,
              renderGap: scenario.expect.kind === "error" ? !visibleNow : false,
            }
          }
        }

        if (result.result === "passed") {
          result.toolResults = fixture.toolResults().slice(-2)
          result.policyFetches = fixture.policyFetches()
          if (scenario.checks?.mcpCalls !== undefined && result.mcpCalls !== scenario.checks.mcpCalls) {
            result.result = "failed"
            result.error = `Expected early mcp call count ${scenario.checks.mcpCalls}, saw ${result.mcpCalls}`
          }
          if (scenario.checks?.sideEffectAbsent && existsSync(join(workspace, sideEffect))) {
            result.result = "failed"
            result.error = "Denied shell command created side-effect marker"
          }
          if (scenario.checks?.fileExists) {
            const absent = scenario.checks.fileExists.filter((file) => !existsSync(join(workspace, file)))
            if (absent.length) {
              result.result = "failed"
              result.error = `Expected file(s) not created: ${absent.join(", ")}`
            }
          }
          const text = result.observed ?? ""
          if (scenario.checks?.absent && scenario.checks.absent.test(text)) {
            result.result = "failed"
            result.error = `Unexpected text ${scenario.checks.absent}`
          }
          if (scenario.checks?.present && !scenario.checks.present.test(text)) {
            result.result = "failed"
            result.error = `Expected text ${scenario.checks.present} missing`
          }
        }
      } catch (error) {
        const shot = await shoot(`${scenario.id}-failed`)
        if (shot) shots.push(shot)
        result = {
          id: scenario.id,
          title: scenario.title,
          group: scenario.group,
          result: "failed",
          attribution: scenario.expect.attribution,
          expected: expectText,
          screenshots: shots,
          observed: (await bodyText(chatTarget.body)).slice(-1200),
          mcpCalls: fixture.mcpCalls().length,
          missingTools: fixture.missingTools(),
          error: error instanceof Error ? (error.message ?? String(error)) : String(error),
        }
        await clickButton(chatTarget.body, "^Deny$")
        await Bun.sleep(200)
        await clickButton(chatTarget.body, "^Reject$")
      }
      result.toolResults ??= fixture.toolResults().slice(-2)
      result.policyFetches ??= fixture.policyFetches()
      results.push(result)
    }
    return results
  } finally {
    if (editor) await stop(editor, browser)
    const [stdout, stderr] = await Promise.all([
      Promise.race([stdoutPromise ?? "", Bun.sleep(2_000).then(() => "")]),
      Promise.race([stderrPromise ?? "", Bun.sleep(2_000).then(() => "")]),
    ])
    writeFileSync(join(outputRoot, "chat-matrix.log"), `${stdout}\n${stderr}`)
    const logs = join(userData, "logs")
    if (existsSync(logs)) cpSync(logs, join(outputRoot, "chat-matrix-vscode-logs"), { recursive: true, force: true })
    await command(binary, ["account", "logout"], { cwd: workspace, env: fixture.env, allowFailure: true })
    fixture.stop()
    rmSync(root, { recursive: true, force: true })
  }
}

mkdirSync(outputRoot, { recursive: true })
const reuse = process.env.KILO_MANAGED_POLICY_E2E_SKIP_BUILD === "1"
let binaryDigest = ""
let vsixDigest = ""
if (!reuse || !existsSync(vsix)) {
  console.log("[policy-e2e] build bundled Core and extension")
  await command("bun", ["script/local-bin.ts", "--force", "--compiled"], { cwd: packageRoot })
  await command("bun", ["run", "package"], { cwd: packageRoot })
  await command("bunx", ["vsce", "package", "--no-dependencies", "--skip-license", "-o", vsix], {
    cwd: packageRoot,
    env: { npm_config_ignore_scripts: "true" },
  })
  binaryDigest = await verify({ file: vsix, binary, entry })
  vsixDigest = createHash("sha256").update(readFileSync(vsix)).digest("hex")
}

const downloaded = await downloadAndUnzipVSCode("stable")
const executable = existsSync(downloaded) ? downloaded : join(dirname(downloaded), "Code")
if (!existsSync(executable)) throw new Error(`Downloaded VS Code executable does not exist: ${downloaded}`)
const cli = resolveCliArgsFromVSCodeExecutablePath(executable)
const extensions = join(outputRoot, "extensions")
const installData = join(outputRoot, "install-data")
mkdirSync(extensions, { recursive: true })
mkdirSync(installData, { recursive: true })
const installed = readdirSync(extensions).find((name) => name.startsWith("kilocode.kilo-code-"))
if (!reuse || !installed) {
  await command(cli[0] ?? executable, [
    ...cli.slice(1),
    "--install-extension",
    vsix,
    "--force",
    `--extensions-dir=${extensions}`,
    `--user-data-dir=${installData}`,
  ])
}
console.log("[policy-e2e] packaged extension installed")
const version = await command(cli[0] ?? executable, [...cli.slice(1), "--version"])
const revision = await command("git", ["rev-parse", "HEAD"], { cwd: repositoryRoot })

const only = process.env.KILO_MANAGED_POLICY_E2E_ONLY
const uiScenarios = buildUiScenarios().filter((scenario) => matches(only, scenario.id, "CFG"))
const results: CaseResult[] = []
for (const scenario of uiScenarios) {
  results.push(await runUiScenario(scenario, executable, extensions))
}

results.push(...(await runChatScenarios(buildChatScenarios, only, executable, extensions)))

const report = {
  revision: revision.stdout.trim(),
  platform: `${process.platform}-${process.arch}`,
  vscode: version.stdout.trim().split("\n")[0],
  vsix,
  vsixSha256: vsixDigest,
  bundledCliSha256: binaryDigest,
  results,
}
const reportPath = join(outputRoot, "results.json")
writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n")
console.log(
  JSON.stringify({
    report: reportPath,
    passed: results.filter((result) => result.result === "passed").length,
    failed: results.filter((result) => result.result === "failed").length,
    blocked: results.filter((result) => result.result === "blocked").length,
    total: results.length,
  }),
)
