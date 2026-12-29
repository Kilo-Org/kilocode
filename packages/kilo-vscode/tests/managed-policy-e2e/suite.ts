import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chromium, type Browser, type Frame, type Locator, type Page } from "playwright-core"
import {
  clearPolicyCache,
  organizationID,
  prepareWorkspace,
  secondOrganizationID,
  sideEffect,
  startManagedPolicyFixture,
  type CloudSessionFixture,
  type ManagedPolicyFixture,
  type PolicyMode,
} from "@kilocode/kilo-e2e/managed-policy/fixture"
import {
  buildChatScenarios,
  reload,
  type ChatScenario,
  type ChatSession,
  type CloudHistoryScenario,
  type UiScenario,
} from "@kilocode/kilo-e2e/managed-policy/scenarios"
import { allocatePort, cdpConfig, cdpTimeoutFailure, launchFailure } from "./diagnostics"
import { SetupError } from "./errors"
import { cdpUrl, launchArgs } from "./launch"
import type { CaseResult } from "./report"
import type { Selection } from "./selection"

export type SeedCommand = { command: string; args: string[]; cwd?: string }

export type Runtime = {
  artifactDir: string
  reportDir: string
  executable: string
  cli: string
  extensions: string
  seed: SeedCommand
  headless?: boolean
  signal?: AbortSignal
  logs?: string[]
  screenshots?: string[]
  cleanupFailures?: string[]
  results?: CaseResult[]
}

let activeSignal: AbortSignal | undefined

function aborted(runtime: Runtime) {
  return runtime.signal?.aborted === true
}

function stopped() {
  return activeSignal?.aborted === true
}

function notRun(id: string, title: string, group: string): CaseResult {
  return {
    id,
    title,
    group,
    result: "not_run",
    attribution: "n/a (interrupted)",
    expected: "",
    screenshots: [],
    observed: "Interrupted before completion",
  }
}

function bindAbort(runtime: Runtime, editor: Bun.Subprocess, browser: () => Browser | undefined): () => void {
  const signal = runtime.signal
  if (!signal) return () => undefined
  const abort = () => {
    try {
      browser()
        ?.close()
        .catch(() => undefined)
    } catch {
      void 0
    }
    try {
      editor.kill("SIGTERM")
    } catch {
      void 0
    }
  }
  if (signal.aborted) abort()
  signal.addEventListener("abort", abort)
  return () => signal.removeEventListener("abort", abort)
}

export type CommandResult = { exit: number; stdout: string; stderr: string }

class Blocking extends Error {}

async function bounded<T>(promise: Promise<T>, milliseconds: number, fallback: T) {
  if (stopped()) throw new Error("Interrupted")
  return Promise.race([promise, Bun.sleep(milliseconds).then(() => fallback)])
}

export async function command(
  executable: string,
  args: string[],
  options: {
    cwd?: string
    env?: Record<string, string | undefined>
    allowFailure?: boolean
    signal?: AbortSignal
    timeout?: number
  } = {},
): Promise<CommandResult> {
  const env: Record<string, string | undefined> = { ...process.env }
  for (const [key, value] of Object.entries(options.env ?? {})) {
    if (value === undefined) delete env[key]
    else env[key] = value
  }
  const child = Bun.spawn([executable, ...args], {
    cwd: options.cwd,
    env,
    stdout: "pipe",
    stderr: "pipe",
  })
  const streams = [child.stdout, child.stderr].map((stream) => {
    if (!stream) return { done: Promise.resolve(), cancel: async () => undefined, text: () => "" }
    const reader = stream.getReader()
    const decoder = new TextDecoder()
    let text = ""
    let finished = false
    const done = (async () => {
      try {
        while (true) {
          const chunk = await reader.read()
          if (chunk.done) break
          if (chunk.value) text += decoder.decode(chunk.value, { stream: true })
        }
        text += decoder.decode()
      } catch {
        void 0
      } finally {
        finished = true
      }
    })()
    return {
      done,
      text: () => text,
      cancel: async () => {
        if (finished) return
        try {
          await reader.cancel()
        } catch {
          void 0
        }
      },
    }
  })
  let killed = false
  let escalate: ReturnType<typeof setTimeout> | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  const terminate = () => {
    if (killed) return
    killed = true
    try {
      child.kill("SIGTERM")
    } catch {
      void 0
    }
    escalate = setTimeout(() => {
      try {
        child.kill("SIGKILL")
      } catch {
        void 0
      }
    }, 2_000)
  }
  const onAbort = () => terminate()
  if (options.signal) {
    if (options.signal.aborted) onAbort()
    else options.signal.addEventListener("abort", onAbort, { once: true })
  }
  if (options.timeout) deadline = setTimeout(terminate, options.timeout)
  const exit = await child.exited.finally(() => {
    if (escalate) clearTimeout(escalate)
    if (deadline) clearTimeout(deadline)
    options.signal?.removeEventListener("abort", onAbort)
  })
  const grace = killed ? 500 : 2_000
  const collect = async (item: (typeof streams)[number]) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = await Promise.race([
      item.done.then(() => false),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), grace)
      }),
    ])
    if (timer) clearTimeout(timer)
    if (timedOut) await item.cancel()
    return item.text()
  }
  const [stdout, stderr] = await Promise.all(streams.map(collect))
  if (exit !== 0 && !options.allowFailure) {
    throw new Error(`${executable} ${args.join(" ")} exited ${exit}\n${stdout}\n${stderr}`)
  }
  return { exit, stdout, stderr }
}

async function port() {
  return await allocatePort(cdpConfig().port)
}

type Launched = ReturnType<typeof launch>

function captureStream(stream: ReadableStream<Uint8Array> | undefined) {
  if (!stream) return { done: Promise.resolve(""), text: () => "" }
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let text = ""
  const done = (async () => {
    try {
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        if (chunk.value) text += decoder.decode(chunk.value, { stream: true })
      }
      text += decoder.decode()
    } catch {
      void 0
    }
    return text
  })()
  return { done, text: () => text }
}

async function connect(
  debuggingPort: number,
  options: { launched?: Launched; log?: string; signal?: AbortSignal } = {},
) {
  const config = cdpConfig()
  const deadline = Date.now() + config.timeout
  const halted = () => (options.signal ?? activeSignal)?.aborted === true
  let last: unknown
  while (Date.now() < deadline) {
    if (halted()) throw new Error("Interrupted")
    const status = options.launched?.status()
    if (status?.exited) {
      throw new SetupError(
        launchFailure({
          port: debuggingPort,
          exit: status.code,
          output: options.launched?.output(),
          log: options.log,
        }),
      )
    }
    const remaining = Math.max(250, deadline - Date.now())
    try {
      return await chromium.connectOverCDP(cdpUrl(debuggingPort), { timeout: Math.min(5_000, remaining) })
    } catch (error) {
      last = error
      await Bun.sleep(250)
    }
  }
  const status = options.launched?.status()
  if (status?.exited) {
    throw new SetupError(
      launchFailure({
        port: debuggingPort,
        exit: status.code,
        output: options.launched?.output(),
        log: options.log,
      }),
    )
  }
  throw new SetupError(
    cdpTimeoutFailure({
      port: debuggingPort,
      timeout: config.timeout,
      error: last,
      output: options.launched?.output(),
      log: options.log,
    }),
  )
}

async function workbench(browser: Browser) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (stopped()) throw new Error("Interrupted")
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

async function chat(browser: Browser, timeout = 20_000, exclude: Frame[] = []) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    for (const frame of frames(browser)) {
      if (exclude.includes(frame)) continue
      const direct = frame.locator("textarea.prompt-input")
      if (
        await bounded(
          direct.count().catch(() => 0),
          500,
          0,
        )
      ) {
        return { frame, prompt: direct, body: frame.locator("body") }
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
        return { frame: nestedFrame, prompt: nested, body: nestedFrame.locator("body") }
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
  let buttons: { label: string; disabled: boolean }[] = []
  while (Date.now() < deadline) {
    buttons = await bounded(
      body
        .evaluate((element) =>
          [...element.querySelectorAll<HTMLButtonElement>("button")].map((button) => ({
            label: button.getAttribute("aria-label") ?? button.textContent?.trim().slice(0, 80) ?? "",
            disabled: button.disabled,
          })),
        )
        .catch(() => []),
      1_000,
      [],
    )
    if (
      buttons.some(
        (button) =>
          !button.disabled && button.label.startsWith("Select model:") && !button.label.includes("No providers"),
      )
    ) {
      return
    }
    await Bun.sleep(100)
  }
  throw new Error(
    `Kilo did not load the local fixture model; buttons: ${JSON.stringify(buttons.slice(0, 20))}; body: ${(
      await bodyText(body)
    ).slice(-1200)}`,
  )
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

async function waitForIdle(body: Locator, timeout = 25_000) {
  const deadline = Date.now() + timeout
  let text = ""
  while (Date.now() < deadline) {
    text = await bodyText(body)
    if (!/Writing response|Considering next steps|Esc\s+to stop/i.test(text)) return
    await Bun.sleep(200)
  }
  throw new Error(`Kilo session did not become idle; latest text:\n${text.slice(-600)}`)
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

async function stop(process: Bun.Subprocess, browser: Browser | undefined): Promise<boolean> {
  let exited = false
  const done = process.exited.then(() => {
    exited = true
  })
  try {
    if (!exited) {
      process.kill("SIGTERM")
      await Promise.race([done, Bun.sleep(2_000)])
      if (!exited) {
        process.kill("SIGKILL")
        await Promise.race([done, Bun.sleep(500)])
      }
    }
  } catch {
    void 0
  }
  try {
    if (browser) await Promise.race([browser.close().catch(() => undefined), Bun.sleep(2_000)])
  } catch {
    void 0
  }
  return exited
}

type SessionCleanup = {
  cli: string
  failures?: string[]
  editor?: Bun.Subprocess
  browser?: Browser
  stdout?: Promise<string>
  stderr?: Promise<string>
  log: string
  copyLogsFrom?: string
  copyLogsTo?: string
  fixture?: ManagedPolicyFixture
  workspace?: string
  root?: string
  loggedIn?: boolean
}

async function cleanup(input: SessionCleanup) {
  const fail = (detail: string) => input.failures?.push(detail)
  try {
    const exited = input.editor ? await stop(input.editor, input.browser) : true
    if (!input.editor && input.browser) {
      await Promise.race([input.browser.close().catch(() => undefined), Bun.sleep(2_000)])
    }
    if (input.editor && !exited) fail("VS Code editor process did not exit")
  } catch (error) {
    fail(`VS Code editor cleanup failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    const [stdout, stderr] = await Promise.all([
      Promise.race([(input.stdout ?? Promise.resolve("")).catch(() => ""), Bun.sleep(2_000).then(() => "")]),
      Promise.race([(input.stderr ?? Promise.resolve("")).catch(() => ""), Bun.sleep(2_000).then(() => "")]),
    ])
    writeFileSync(input.log, `${stdout}\n${stderr}`)
  } catch (error) {
    fail(`VS Code log write failed for ${input.log}: ${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    if (input.copyLogsFrom && input.copyLogsTo && existsSync(input.copyLogsFrom)) {
      rmSync(input.copyLogsTo, { recursive: true, force: true })
      cpSync(input.copyLogsFrom, input.copyLogsTo, { recursive: true, force: true })
    }
  } catch (error) {
    fail(`VS Code log copy failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    if (input.loggedIn && input.fixture && input.workspace) {
      await command(input.cli, ["account", "logout"], {
        cwd: input.workspace,
        env: input.fixture.env,
        allowFailure: true,
        timeout: 5_000,
      })
    }
  } catch (error) {
    fail(`CLI logout failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    input.fixture?.stop()
  } catch (error) {
    fail(`Fixture stop failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    if (input.root) rmSync(input.root, { recursive: true, force: true })
  } catch (error) {
    fail(`Session temp cleanup failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function writeSettings(userData: string) {
  writeFileSync(
    join(userData, "User", "settings.json"),
    JSON.stringify({
      "workbench.startupEditor": "none",
      "security.workspace.trust.enabled": false,
      "telemetry.telemetryLevel": "off",
      "kilo-code.new.model.providerID": "kilo",
      "kilo-code.new.model.modelID": "kilo-auto/free",
      "kilo-code.new.agentWorkStyle": "autonomous",
      "kilo-code.new.autoApprove.enabled": false,
      "kilo-code.new.experimental.browserAutomation": true,
    }),
  )
}

function initialize(workspace: string, root: string) {
  prepareWorkspace(workspace, root)
  const config = join(workspace, ".kilo")
  mkdirSync(join(config, "node_modules"), { recursive: true })
  writeFileSync(join(config, "package.json"), JSON.stringify({ name: "kilo-e2e-project", private: true }))
  writeFileSync(
    join(config, "package-lock.json"),
    JSON.stringify({
      name: "kilo-e2e-project",
      lockfileVersion: 3,
      packages: { "": { dependencies: { "@kilocode/plugin": "*" } } },
    }),
  )
  Bun.spawnSync(["git", "init", "-q", workspace], { stdout: "ignore", stderr: "ignore" })
}
function launch(
  runtime: Runtime,
  input: { workspace: string; userData: string; debug: number; env: Record<string, string> },
) {
  if (stopped()) throw new Error("Interrupted")
  const args = launchArgs({
    workspace: input.workspace,
    userData: input.userData,
    extensions: runtime.extensions,
    debug: input.debug,
    headless: runtime.headless,
  })
  const editor = Bun.spawn([runtime.executable, ...args], {
    cwd: input.workspace,
    env: { ...process.env, ...input.env },
    stdout: "pipe",
    stderr: "pipe",
  })
  const stdout = captureStream(editor.stdout)
  const stderr = captureStream(editor.stderr)
  const exit: { code: number | null } = { code: null }
  void editor.exited
    .then((code) => {
      exit.code = code
    })
    .catch(() => undefined)
  return {
    editor,
    stdout: stdout.done,
    stderr: stderr.done,
    output: () => [stdout.text(), stderr.text()].filter(Boolean).join("\n"),
    status: () => ({ exited: exit.code !== null, code: exit.code }),
  }
}

async function enroll(cli: string, fixture: ManagedPolicyFixture, workspace: string, signal?: AbortSignal) {
  await command(cli, ["account", "login", "--device"], { cwd: workspace, env: fixture.env, signal })
  await command(cli, ["account", "select-organization", organizationID, "--device"], {
    cwd: workspace,
    env: fixture.env,
    signal,
  })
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

async function enableIndexingConsent(page: Page, browser: Browser) {
  await openCommand(page, "Settings")
  const settings = await findFrame(browser, /Global Config/i)
  await clickTab(settings, /^Indexing$/i)
  const deadline = Date.now() + 15_000
  let result: { ok: boolean; checked?: boolean } = { ok: false }
  while (Date.now() < deadline && !result.ok) {
    result = await settings
      .evaluate(() => {
        const row = [...document.querySelectorAll<HTMLElement>('[data-slot="settings-row"]')].find(
          (element) => element.getAttribute("data-search-label") === "Enable indexing",
        )
        const control = row?.querySelector<HTMLElement>('[role="switch"], button')
        if (!control) return { ok: false }
        const checked =
          control.getAttribute("aria-checked") === "true" || control.getAttribute("data-checked") === "true"
        if (!checked) control.click()
        return { ok: true, checked }
      })
      .catch(() => ({ ok: false }))
    if (!result.ok) await Bun.sleep(200)
  }
  if (!result.ok) throw new Error("Indexing consent switch was not available in settings")
  const statusDeadline = Date.now() + 20_000
  let text = ""
  while (Date.now() < statusDeadline) {
    text = await settings.locator("body").innerText()
    if (!/Indexing disabled/i.test(text)) break
    await Bun.sleep(250)
  }
  await page
    .evaluate(() => {
      const tab = document.querySelector(".tabs-container .tab.active")
      const close = tab?.querySelector('.codicon-close, [aria-label*="Close"]')
      close?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    .catch(() => undefined)
  await Bun.sleep(400)
}

async function clickTab(frame: Frame, match: RegExp) {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    const tabs = frame.locator('[role="tab"], button, [role="button"]')
    const count = await bounded(
      tabs.count().catch(() => 0),
      500,
      0,
    )
    for (let index = 0; index < count; index += 1) {
      const tab = tabs.nth(index)
      const text = await bounded(
        tab.innerText().catch(() => ""),
        400,
        "",
      )
      const label =
        (await bounded(
          tab.getAttribute("aria-label").catch(() => ""),
          400,
          "",
        )) ?? ""
      if (!match.test(text.trim()) && !match.test(label.trim())) continue
      const clicked = await tab
        .click({ timeout: 3_000 })
        .then(() => true)
        .catch(() => false)
      if (clicked) return
      const dispatched = await bounded(
        tab
          .dispatchEvent("click")
          .then(() => true)
          .catch(() => false),
        1_000,
        false,
      )
      if (dispatched) return
    }
    await Bun.sleep(200)
  }
  throw new Error(`Could not click tab matching ${match}`)
}

// eslint-disable-next-line complexity
async function runUiScenario(scenario: UiScenario, runtime: Runtime): Promise<CaseResult> {
  const shots: string[] = []
  const observed: string[] = []
  let capture: Page | undefined
  let browser: Browser | undefined
  let editor: Bun.Subprocess | undefined
  let stdoutPromise: Promise<string> | undefined
  let stderrPromise: Promise<string> | undefined
  let root: string | undefined
  let workspace = ""
  let fixtureRef: ManagedPolicyFixture | undefined
  let loggedIn = false
  let detach: (() => void) | undefined
  const shoot = async (suffix: string) => {
    const file = join(runtime.artifactDir, `${scenario.id}${suffix}.png`)
    const shown = join(runtime.reportDir, `${scenario.id}${suffix}.png`)
    try {
      rmSync(file, { force: true })
    } catch {
      void 0
    }
    if (!capture) return
    try {
      await capture.screenshot({ path: file, animations: "disabled" })
    } catch {
      return
    }
    if (existsSync(file)) shots.push(shown)
  }
  try {
    if (scenario.action === "org-switch" && process.platform === "win32") {
      throw new Blocking("Organization switch browser challenge uses Windows ShellExecuteW and cannot be shimmed")
    }
    root = realpathSync(mkdtempSync(join(tmpdir(), `kmp-ui-${scenario.id.slice(0, 8).toLowerCase()}-`)))
    const home = join(root, "home")
    workspace = join(root, "workspace")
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
    initialize(workspace, root)
    writeSettings(userData)
    const fixture = startManagedPolicyFixture({ home, workspace, options: scenario.fixture })
    fixtureRef = fixture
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
    console.log(`[policy-e2e] ${scenario.id}: enroll`)
    if (scenario.loginOnly) {
      await command(runtime.seed.command, runtime.seed.args, {
        cwd: runtime.seed.cwd ?? workspace,
        env: fixture.env,
        signal: runtime.signal,
      })
    } else {
      await enroll(runtime.cli, fixture, workspace, runtime.signal)
    }
    if (stopped()) throw new Error("Interrupted")
    loggedIn = true
    fixture.setPolicy(scenario.policy)
    clearPolicyCache(home)
    const launched = launch(runtime, { workspace, userData, debug, env: fixture.env })
    editor = launched.editor
    stdoutPromise = launched.stdout
    stderrPromise = launched.stderr
    detach = bindAbort(runtime, editor, () => browser)
    browser = await connect(debug, {
      launched,
      log: join(runtime.artifactDir, `${scenario.id}.log`),
      signal: runtime.signal,
    })
    const page = await workbench(browser)
    capture = page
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
        if (!matched && !scenario.expect.tooltip.test(label ?? "")) {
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
      const settings = await findFrame(browser, /Global Config/i)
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
      if (scenario.expect.absent && scenario.expect.absent.test(text)) {
        throw new Error(`Unexpected ${scenario.expect.absent} in settings frame; text:\n${text.slice(0, 1500)}`)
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
    } else if (scenario.action === "org-switch") {
      await openCommand(page, "Profile")
      const profile = await findFrame(browser, /ORGANIZATION POLICY|Personal Account/i)
      const text = () =>
        bounded(
          profile
            .locator("body")
            .innerText()
            .catch(() => ""),
          1_200,
          "",
        )
      await waitForValue(text, (value) => value.trim().length > 0, 15_000, "profile panel")
      const trigger = profile.locator('[aria-label="Organization policy"]').first()
      await trigger.click({ timeout: 5_000 })
      const option = profile
        .locator('[role="option"], [data-slot="select-select-item"]')
        .filter({ hasText: "Managed Policy Second Org" })
        .first()
      await option.waitFor({ state: "visible", timeout: 10_000 })
      await option.click({ timeout: 5_000 })
      const browserLog = fixture.env.KILO_FAKE_BROWSER_LOG
      const deadline = Date.now() + 15_000
      let authorizationUrl = ""
      while (Date.now() < deadline) {
        if (existsSync(browserLog)) {
          authorizationUrl = readFileSync(browserLog, "utf8").trim()
          if (authorizationUrl) break
        }
        await Bun.sleep(150)
      }
      if (!authorizationUrl) throw new Error("Organization switch did not open a browser URL")
      await waitForValue(
        text,
        (value) => (scenario.expect.text ? scenario.expect.text.test(value) : value.includes("org-device-challenge")),
        15_000,
        "organization switch challenge",
      )
      const challengeText = await text()
      if (scenario.expect.text && !scenario.expect.text.test(challengeText)) {
        throw new Error(`Expected ${scenario.expect.text} in challenge; text:\n${challengeText.slice(0, 1500)}`)
      }
      await shoot("-challenge")
      if (scenario.orgSwitch === "cancel") {
        await profile.locator(".org-device-challenge-cancel").first().click({ timeout: 5_000 })
      } else {
        const callback = fixture.authorizeBrowser(authorizationUrl, scenario.orgSwitch ?? "approve")
        const response = await fetch(callback)
        if (!response.ok) throw new Error(`Organization callback returned HTTP ${response.status}`)
      }
      await waitForValue(
        text,
        (value) => (scenario.expect.textAfter ? scenario.expect.textAfter.test(value) : true),
        15_000,
        "organization switch result",
      )
      if (scenario.expect.absentAfter) {
        await waitForValue(
          text,
          (value) => value.trim().length > 0 && !scenario.expect.absentAfter?.test(value),
          10_000,
          "organization switch challenge to close",
        )
      }
      if (scenario.expect.absentAfter && scenario.expect.textAfter) {
        const settled = await text()
        if (!scenario.expect.textAfter.test(settled)) {
          throw new Error(
            `Expected ${scenario.expect.textAfter} after the challenge closed; text:\n${settled.slice(0, 1200)}`,
          )
        }
      }
      observed.push((await text()).slice(0, 1500))
      await shoot("-result")
    } else if (scenario.action === "turn") {
      await waitForModel(chatTarget.body)
      const text = scenario.prompt ?? "Policy probe"
      await sendPrompt(chatTarget.prompt, chatTarget.body, `E2E ${scenario.id}: ${text}`)
      let after = ""
      if (scenario.expect.errorCard) {
        const pattern = scenario.expect.errorCard
        const cardTexts = await waitForValue(
          async () =>
            await bounded(
              chatTarget.body
                .locator(".error-card .error-card-message")
                .allInnerTexts()
                .catch(() => []),
              1_000,
              [] as string[],
            ),
          (texts) => texts.some((text) => pattern.test(text)),
          40_000,
          "in-chat error card",
        )
        after = await bodyText(chatTarget.body)
        observed.push(`in-chat error card: ${cardTexts.find((text) => pattern.test(text)) ?? ""}`)
        await waitForIdle(chatTarget.body).catch(() => undefined)
        const toastTexts = await bounded(
          chatTarget.body
            .locator('[data-component="toast"]')
            .allInnerTexts()
            .catch(() => []),
          1_000,
          [] as string[],
        )
        if (toastTexts.some((text) => pattern.test(text))) {
          throw new Error(`Policy refusal was rendered as a toast: ${toastTexts.join(" | ")}`)
        }
      } else {
        after = await waitForText(
          chatTarget.body,
          scenario.expect.text ?? new RegExp(`Finished ${scenario.id}\\.`),
          40_000,
          `E2E ${scenario.id}:`,
        )
        observed.push(after.slice(-800))
        await waitForIdle(chatTarget.body).catch(() => undefined)
      }
      if (scenario.expect.text && !scenario.expect.text.test(after)) {
        throw new Error(`Expected ${scenario.expect.text} after prompt; text:\n${after.slice(-1200)}`)
      }
      if (scenario.resolvePolicy) {
        const revision = fixture.setPolicy(scenario.resolvePolicy)
        await reloadPolicy(chatTarget, fixture, revision)
        const cleared = await waitForValue(
          () => bodyText(chatTarget.body),
          (value) => value.trim().length > 0 && !(scenario.expect.errorCard ?? scenario.expect.text)!.test(value),
          20_000,
          "in-chat error card to clear after /reload",
        )
        observed.push(`resolved after /reload: ${cleared.slice(-300)}`)
        await shoot("-resolved")
        const followUp = `E2E ${scenario.id}: recovery probe`
        await sendPrompt(chatTarget.prompt, chatTarget.body, followUp)
        const final = await waitForText(
          chatTarget.body,
          scenario.expect.textAfter ?? new RegExp(`Finished ${scenario.id}\\.`),
          40_000,
          followUp,
        )
        await waitForIdle(chatTarget.body).catch(() => undefined)
        if (scenario.expect.textAfter && !scenario.expect.textAfter.test(final)) {
          throw new Error(`Expected ${scenario.expect.textAfter} after recovery; text:\n${final.slice(-1200)}`)
        }
        if (scenario.expect.errorCard && scenario.expect.errorCard.test(final)) {
          throw new Error(`Policy error card text remained after recovery; text:\n${final.slice(-1200)}`)
        }
        observed.push(`recovered: ${final.slice(-300)}`)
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
        errorCard: scenario.expect.errorCard?.source,
        absent: scenario.expect.absent?.source,
        textAfter: scenario.expect.textAfter?.source,
        tooltip: scenario.expect.tooltip?.source,
        cost: scenario.expect.cost,
      }),
      screenshots: shots,
      observed: observed.join("\n").slice(0, 2500),
    }
  } catch (error) {
    await shoot("-failed")
    if (error instanceof SetupError && !aborted(runtime)) {
      if (shots.length) runtime.screenshots?.push(...shots)
      throw error
    }
    return {
      id: scenario.id,
      title: scenario.title,
      group: "CFG",
      result: aborted(runtime) ? "not_run" : error instanceof Blocking ? "blocked" : "failed",
      attribution: scenario.attribution,
      expected: JSON.stringify({
        text: scenario.expect.text?.source,
        errorCard: scenario.expect.errorCard?.source,
        absent: scenario.expect.absent?.source,
        textAfter: scenario.expect.textAfter?.source,
        tooltip: scenario.expect.tooltip?.source,
        cost: scenario.expect.cost,
      }),
      screenshots: shots,
      observed: observed.join("\n").slice(0, 2500),
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    }
  } finally {
    detach?.()
    runtime.logs?.push(join(runtime.reportDir, `${scenario.id}.log`))
    await cleanup({
      cli: runtime.cli,
      failures: runtime.cleanupFailures,
      editor,
      browser,
      stdout: stdoutPromise,
      stderr: stderrPromise,
      log: join(runtime.artifactDir, `${scenario.id}.log`),
      copyLogsFrom: root ? join(root, "user-data", "logs") : undefined,
      copyLogsTo: join(runtime.artifactDir, `${scenario.id}-vscode-logs`),
      fixture: fixtureRef,
      workspace: workspace || undefined,
      root,
      loggedIn,
    })
  }
}

async function waitForValue<T>(
  read: () => Promise<T>,
  accept: (value: T) => boolean,
  timeout = 15_000,
  label = "condition",
) {
  const deadline = Date.now() + timeout
  let value = await read()
  while (!accept(value) && Date.now() < deadline) {
    await Bun.sleep(200)
    value = await read()
  }
  if (!accept(value)) throw new Error(`Timed out waiting for ${label}; latest=${JSON.stringify(value).slice(0, 600)}`)
  return value
}

type ChatTarget = Awaited<ReturnType<typeof chat>>

async function modelPickerText(chatTarget: ChatTarget) {
  const popover = chatTarget.body.locator(".model-selector-popover").first()
  if (
    !(await bounded(
      popover.count().catch(() => 0),
      500,
      0,
    ))
  )
    return ""
  return await bounded(
    popover.innerText().catch(() => ""),
    1_000,
    "",
  )
}

async function openModelPicker(chatTarget: ChatTarget) {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const opened = await bounded(
      chatTarget.body
        .locator(".model-selector-popover")
        .count()
        .catch(() => 0),
      500,
      0,
    )
    if (opened > 0) return
    const clicked = await bounded(
      chatTarget.body.evaluate((element) => {
        const button = [...element.querySelectorAll<HTMLButtonElement>('button[aria-label^="Select model:"]')].find(
          (candidate) =>
            !candidate.closest(".model-selector-popover") &&
            !candidate.disabled &&
            candidate.getAttribute("aria-disabled") !== "true",
        )
        button?.click()
        return Boolean(button)
      }),
      2_000,
      false,
    )
    if (clicked) {
      await Bun.sleep(500)
      const count = await bounded(
        chatTarget.body
          .locator(".model-selector-popover")
          .count()
          .catch(() => 0),
        500,
        0,
      )
      if (count > 0) return
    }
    await Bun.sleep(250)
  }
  throw new Error("Timed out waiting for model picker to open")
}

async function closeModelPicker(chatTarget: ChatTarget) {
  const popover = chatTarget.body.locator(".model-selector-popover")
  if (
    !(await bounded(
      popover.count().catch(() => 0),
      500,
      0,
    ))
  )
    return
  try {
    await chatTarget.body.evaluate((element) => {
      element.ownerDocument.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
  } catch {
    void 0
  }
  try {
    await waitForValue(
      async () =>
        await bounded(
          popover.count().catch(() => 0),
          500,
          0,
        ),
      (count) => count === 0,
      3_000,
      "model picker to close",
    )
  } catch {
    await chatTarget.body.evaluate((element) => {
      const button = [...element.querySelectorAll<HTMLButtonElement>('button[aria-label^="Select model:"]')].find(
        (candidate) => !candidate.closest(".model-selector-popover"),
      )
      button?.click()
    })
    await Bun.sleep(300)
  }
}

async function waitForModelPicker(
  chatTarget: ChatTarget,
  accept: (text: string) => boolean,
  timeout: number,
  label: string,
) {
  const deadline = Date.now() + timeout
  let last = ""
  while (Date.now() < deadline) {
    await openModelPicker(chatTarget)
    const text = await modelPickerText(chatTarget)
    last = text
    if (accept(text)) return text
    await closeModelPicker(chatTarget)
    await Bun.sleep(300)
  }
  throw new Error(`${label}; latest model picker text:\n${last.slice(0, 1200)}`)
}

async function headerStats(chatTarget: ChatTarget) {
  return await bounded(
    chatTarget.body.evaluate((element) => {
      const node = element.querySelector('[data-slot="task-header-stats"]')
      return node ? (node.textContent ?? "") : ""
    }),
    1_200,
    "",
  )
}

async function reloadPolicy(
  chatTarget: { prompt: Locator; body: Locator },
  fixture: ManagedPolicyFixture,
  revision: number,
  timeout = 20_000,
) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (fixture.policyFetches().includes(revision)) return
    await waitForIdle(chatTarget.body).catch(() => undefined)
    await waitForConnectedPrompt(chatTarget.prompt)
    await sendPrompt(chatTarget.prompt, chatTarget.body, "/reload")
    const settle = Date.now() + 800
    while (Date.now() < settle) {
      if (fixture.policyFetches().includes(revision)) return
      await Bun.sleep(100)
    }
  }
  throw new Error(`Policy reload did not fetch revision ${revision}`)
}

// eslint-disable-next-line complexity
async function runChatScenarios(
  build: (context: { base: string; catalogUrl: string; otherUrl: string }) => ChatScenario[],
  selectedIds: Set<string>,
  runtime: Runtime,
  session: ChatSession = "default",
): Promise<CaseResult[]> {
  if (!selectedIds.size) return []
  const results = runtime.results ?? []
  let browser: Browser | undefined
  let editor: Bun.Subprocess | undefined
  let stdoutPromise: Promise<string> | undefined
  let stderrPromise: Promise<string> | undefined
  let root: string | undefined
  let workspace = ""
  let fixtureRef: ManagedPolicyFixture | undefined
  let loggedIn = false
  let capture: Page | undefined
  let detach: (() => void) | undefined
  const shoot = async (name: string) => {
    const file = join(runtime.artifactDir, `${name}.png`)
    const shown = join(runtime.reportDir, `${name}.png`)
    try {
      rmSync(file, { force: true })
    } catch {
      void 0
    }
    if (!capture) return undefined
    try {
      await capture.screenshot({ path: file, animations: "disabled" })
    } catch {
      return undefined
    }
    return existsSync(file) ? shown : undefined
  }
  try {
    root = realpathSync(mkdtempSync(join(tmpdir(), "kmp-chat-")))
    const home = join(root, "home")
    workspace = join(root, "workspace")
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
    initialize(workspace, root)
    writeSettings(userData)
    const fixture =
      session === "local-permissions"
        ? startManagedPolicyFixture({
            home,
            workspace,
            options: {
              localPermission: { read: "ask", grep: { hello: "deny" }, bash: { "echo local-deny": "deny" } },
              stdioMcp: true,
            },
          })
        : session === "custom-tools"
          ? startManagedPolicyFixture({ home, workspace, options: { customTools: true } })
          : startManagedPolicyFixture({ home, workspace, options: { stdioMcp: session === "default" } })
    fixtureRef = fixture
    const scenarios = build({
      base: fixture.serverBase,
      catalogUrl: fixture.mcpUrl("catalog"),
      otherUrl: fixture.mcpUrl("other"),
    }).filter((scenario) => selectedIds.has(scenario.id))
    fixture.setPolicy({ kind: "document" })
    fixture.setScript([{ kind: "text", text: "Ready." }])
    const debug = await port()
    console.log(`[policy-e2e] chat matrix: enroll`)
    await enroll(runtime.cli, fixture, workspace, runtime.signal)
    if (stopped()) throw new Error("Interrupted")
    loggedIn = true
    clearPolicyCache(home)
    const sessionEnv: Record<string, string> =
      session === "apply-patch"
        ? { KILO_E2E_LLM_URL: `${fixture.serverBase}/api/v1` }
        : session === "code-mode"
          ? { KILO_EXPERIMENTAL_CODE_MODE: "1" }
          : session === "custom-tools"
            ? { KILO_DISABLE_PROJECT_CONFIG: "0", KILO_PURE: "0" }
            : {}
    const launched = launch(runtime, {
      workspace,
      userData,
      debug,
      env: { ...fixture.env, ...sessionEnv },
    })
    editor = launched.editor
    stdoutPromise = launched.stdout
    stderrPromise = launched.stderr
    detach = bindAbort(runtime, editor, () => browser)
    browser = await connect(debug, {
      launched,
      log: join(runtime.artifactDir, "chat-matrix.log"),
      signal: runtime.signal,
    })
    const page = await workbench(browser)
    capture = page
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
    if (selectedIds.has("TOOL-semantic-search-deny")) await enableIndexingConsent(page, browser)
    await Bun.sleep(2_000)

    for (const scenario of scenarios) {
      if (aborted(runtime)) {
        results.push(notRun(scenario.id, scenario.title, scenario.group))
        continue
      }
      console.log(`[policy-e2e] chat ${scenario.id}: run`)
      const expectText = scenario.expect.match.source
      fixture.resetCounters()
      const policyRevision = fixture.setPolicy(scenario.policy)
      fixture.setScript([...scenario.steps, { kind: "text", text: `Finished ${scenario.id}.` }])
      const shots: string[] = []
      let result: CaseResult
      try {
        await reloadPolicy(chatTarget, fixture, policyRevision)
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
              if (scenario.expect.avoid && scenario.expect.avoid.test(after)) {
                throw new Error(
                  `Unexpected text ${scenario.expect.avoid} before approval; text:\n${after.slice(-1000)}`,
                )
              }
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
          await waitForIdle(chatTarget.body).catch(() => undefined)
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
            const notApplicable = scenario.notApplicableWhenMissing === true
            const shot = await shoot(notApplicable ? `${scenario.id}-not-applicable` : `${scenario.id}-missing-tool`)
            if (shot) shots.push(shot)
            result = {
              id: scenario.id,
              title: scenario.title,
              group: scenario.group,
              result: notApplicable ? "not_applicable" : "blocked",
              attribution: notApplicable ? "Not applicable — no built-in tool consumer" : scenario.expect.attribution,
              expected: expectText,
              screenshots: shots,
              observed: after.slice(0, 800),
              missingTools: fixture.missingTools(),
              ...(notApplicable ? {} : { error: "Requested tool is not available in this session" }),
            }
          } else if (!matched) {
            const shot = await shoot(`${scenario.id}-failed`)
            if (shot) shots.push(shot)
            const stopped = aborted(runtime)
            result = {
              id: scenario.id,
              title: scenario.title,
              group: scenario.group,
              result: stopped ? "not_run" : "failed",
              attribution: scenario.expect.attribution,
              expected: expectText,
              screenshots: shots,
              observed: after.slice(-1200),
              missingTools: fixture.missingTools(),
              error: stopped ? "Interrupted before completion" : `Expected ${scenario.expect.match} did not appear`,
            }
          } else {
            await waitForText(chatTarget.body, new RegExp(`Finished ${scenario.id}\\.`), 25_000, prompt).catch(
              () => undefined,
            )
            await waitForIdle(chatTarget.body).catch(() => undefined)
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
          if (
            scenario.checks?.toolResultPresent &&
            !scenario.checks.toolResultPresent.test(fixture.toolResults().join("\n"))
          ) {
            result.result = "failed"
            result.error = `Expected tool result ${scenario.checks.toolResultPresent} missing`
          }
          if (result.result === "passed" && result.renderGap) {
            result.result = "failed"
            result.error = "Expected policy error was not rendered in the VS Code transcript"
          }
        }
      } catch (error) {
        const shot = await shoot(`${scenario.id}-failed`)
        if (shot) shots.push(shot)
        const stopped = aborted(runtime)
        result = {
          id: scenario.id,
          title: scenario.title,
          group: scenario.group,
          result: stopped ? "not_run" : "failed",
          attribution: scenario.expect.attribution,
          expected: expectText,
          screenshots: shots,
          observed: stopped ? "Interrupted before completion" : (await bodyText(chatTarget.body)).slice(-1200),
          mcpCalls: fixture.mcpCalls().length,
          missingTools: fixture.missingTools(),
          error: stopped
            ? "Interrupted before completion"
            : error instanceof Error
              ? (error.message ?? String(error))
              : String(error),
        }
        if (!stopped) {
          await clickButton(chatTarget.body, "^Deny$")
          await Bun.sleep(200)
          await clickButton(chatTarget.body, "^Reject$")
        }
      }
      result.toolResults ??= fixture.toolResults().slice(-2)
      result.policyFetches ??= fixture.policyFetches()
      results.push(result)
    }
    return results
  } catch (error) {
    if (capture && !aborted(runtime)) {
      const file = join(runtime.artifactDir, `chat-${session}-setup-failed.png`)
      const shown = join(runtime.reportDir, `chat-${session}-setup-failed.png`)
      await capture.screenshot({ path: file, animations: "disabled" }).catch(() => undefined)
      if (existsSync(file)) runtime.screenshots?.push(shown)
    }
    throw error
  } finally {
    detach?.()
    runtime.logs?.push(join(runtime.reportDir, "chat-matrix.log"))
    await cleanup({
      cli: runtime.cli,
      failures: runtime.cleanupFailures,
      editor,
      browser,
      stdout: stdoutPromise,
      stderr: stderrPromise,
      log: join(runtime.artifactDir, "chat-matrix.log"),
      copyLogsFrom: root ? join(root, "user-data", "logs") : undefined,
      copyLogsTo: join(runtime.artifactDir, "chat-matrix-vscode-logs"),
      fixture: fixtureRef,
      workspace: workspace || undefined,
      root,
      loggedIn,
    })
  }
}

async function runReloadScenarios(selectedIds: Set<string>, runtime: Runtime): Promise<CaseResult[]> {
  const results = runtime.results ?? []
  for (const scenario of reload) {
    if (!selectedIds.has(scenario.id)) continue
    if (aborted(runtime)) {
      results.push(notRun(scenario.id, scenario.title, "RELOAD"))
      continue
    }
    results.push(await runReloadScenario(scenario, runtime))
  }
  return results
}

// eslint-disable-next-line complexity
async function runReloadScenario(scenario: (typeof reload)[number], runtime: Runtime): Promise<CaseResult> {
  const id = scenario.id
  const title = scenario.title
  const uiProbe = id === "RL-01-reload-policy-ui"
  const dollarsProbe = id === "RL-02-reload-dollars"
  const revisionProbe = id === "RL-03-policy-revision-mid-prompt"
  const unrestrictedProbe = id === "RL-04-reload-unrestricted"
  const expected = uiProbe
    ? "settings notice, auto-approve shield state, and model picker refresh in both directions"
    : dollarsProbe
      ? "session cost hides and restores after /reload"
      : revisionProbe
        ? "stale once-approval is refused with the changed-policy message"
        : "unrestricted-mode tooltip appears and clears after /reload"
  const shots: string[] = []
  const observed: string[] = []
  let capture: Page | undefined
  let browser: Browser | undefined
  let editor: Bun.Subprocess | undefined
  let stdoutPromise: Promise<string> | undefined
  let stderrPromise: Promise<string> | undefined
  let root: string | undefined
  let workspace = ""
  let fixtureRef: ManagedPolicyFixture | undefined
  let loggedIn = false
  let detach: (() => void) | undefined
  const shoot = async (suffix: string) => {
    const file = join(runtime.artifactDir, `${id}-${suffix}.png`)
    const shown = join(runtime.reportDir, `${id}-${suffix}.png`)
    try {
      rmSync(file, { force: true })
    } catch {
      void 0
    }
    if (!capture) return
    try {
      await capture.screenshot({ path: file, animations: "disabled" })
    } catch {
      return
    }
    if (existsSync(file)) shots.push(shown)
  }
  try {
    root = realpathSync(mkdtempSync(join(tmpdir(), "kmp-reload-")))
    const home = join(root, "home")
    workspace = join(root, "workspace")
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
    initialize(workspace, root)
    writeSettings(userData)
    const fixture = startManagedPolicyFixture({ home, workspace, options: { byok: uiProbe } })
    fixtureRef = fixture
    fixture.setProfile({ hasPersonalAccount: true })
    if (revisionProbe) {
      fixture.setPolicy({
        kind: "document",
        layers: [{ schema_version: 2, tools: { read: "ask" } }],
        maxAgeSeconds: 300,
      })
      fixture.setScript([
        { kind: "tool", tool: "read", args: { filePath: join(workspace, "src/allowed.txt") } },
        { kind: "text", text: `Finished ${id}.` },
      ])
    } else {
      fixture.setPolicy({ kind: "document", maxAgeSeconds: 300 })
      fixture.setScript([
        uiProbe || unrestrictedProbe
          ? { kind: "text", text: "Reload probe." }
          : { kind: "text", text: `Finished ${id}.`, usage: { input: 2_000_000, output: 1_500_000 } },
      ])
    }
    const debug = await port()
    console.log(`[policy-e2e] ${id}: enroll`)
    await enroll(runtime.cli, fixture, workspace, runtime.signal)
    if (stopped()) throw new Error("Interrupted")
    loggedIn = true
    clearPolicyCache(home)
    const launched = launch(runtime, { workspace, userData, debug, env: fixture.env })
    editor = launched.editor
    stdoutPromise = launched.stdout
    stderrPromise = launched.stderr
    detach = bindAbort(runtime, editor, () => browser)
    browser = await connect(debug, {
      launched,
      log: join(runtime.artifactDir, `${id}.log`),
      signal: runtime.signal,
    })
    const page = await workbench(browser)
    capture = page
    let chatTarget: ChatTarget | undefined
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

    if (uiProbe) {
      await openCommand(page, "Settings")
      const settings = await findFrame(browser, /Global Config/i)
      await clickTab(settings, /^Providers$/i)
      const settingsText = () =>
        bounded(
          settings
            .locator("body")
            .innerText()
            .catch(() => ""),
          1_500,
          "",
        )
      const notice = /Your organization restricts local inference credentials/i
      await waitForValue(settingsText, (text) => text.trim().length > 0, 15_000, "Providers settings page")
      if (notice.test(await settingsText())) {
        throw new Error("BYOK restriction notice was present before the policy change")
      }
      observed.push("before: Providers settings shows no BYOK restriction")
      await shoot("before")

      await openModelPicker(chatTarget)
      await waitForValue(
        () => modelPickerText(chatTarget),
        (text) => /BYOK Fixture Model/i.test(text),
        10_000,
        "initial model picker to include the BYOK fixture model",
      )
      observed.push("before: model picker includes BYOK fixture model")
      await shoot("picker-before")
      await closeModelPicker(chatTarget)

      const revised = fixture.setPolicy({
        kind: "document",
        configuration: { disable_client_byok: true, disable_auto_approve: true },
        maxAgeSeconds: 300,
      })
      await reloadPolicy(chatTarget, fixture, revised)
      await waitForValue(
        settingsText,
        (text) => notice.test(text),
        15_000,
        "Providers settings BYOK notice after /reload",
      )
      observed.push("restricted: Providers settings refreshed with BYOK restriction notice")

      const shield = chatTarget.body.locator("button.prompt-status-button").first()
      const label = await waitForValue(
        async () =>
          (await bounded(
            shield.getAttribute("aria-label").catch(() => ""),
            500,
            "",
          )) ?? "",
        (value) => /manual approvals/i.test(value),
        10_000,
        "auto-approve state to refresh to manual approvals",
      )
      observed.push(`restricted: shield aria-label=${label}`)
      await shoot("restricted")

      await waitForModelPicker(
        chatTarget,
        (text) => /Managed Policy Model/i.test(text) && !/BYOK Fixture Model/i.test(text),
        30_000,
        "model picker hides BYOK fixture model under disable_client_byok",
      )
      observed.push("restricted: model picker hides BYOK fixture model")
      await shoot("picker-restricted")
      await closeModelPicker(chatTarget)

      const restoredRevision = fixture.setPolicy({ kind: "document", maxAgeSeconds: 300 })
      await reloadPolicy(chatTarget, fixture, restoredRevision)
      await waitForValue(
        settingsText,
        (text) => text.trim().length > 0 && !notice.test(text),
        15_000,
        "Providers BYOK notice to clear after /reload",
      )
      observed.push("restored: Providers settings cleared BYOK restriction notice")
      const restoredLabel = await waitForValue(
        async () =>
          (await bounded(
            shield.getAttribute("aria-label").catch(() => ""),
            500,
            "",
          )) ?? "",
        (value) => value.trim().length > 0 && !/manual approvals/i.test(value),
        10_000,
        "auto-approve state to refresh after policy restore",
      )
      observed.push(`restored: shield aria-label=${restoredLabel}`)

      await waitForModelPicker(
        chatTarget,
        (text) => /BYOK Fixture Model/i.test(text),
        30_000,
        "model picker to restore BYOK fixture model",
      )
      observed.push("restored: model picker lists BYOK fixture model again")
      await shoot("restored")
      await closeModelPicker(chatTarget)
    } else if (dollarsProbe) {
      const prompt = `E2E ${id}: dollar visibility probe`
      await sendPrompt(chatTarget.prompt, chatTarget.body, prompt)
      await waitForText(chatTarget.body, new RegExp(`Finished ${id}\\.`), 40_000, prompt)
      await waitForIdle(chatTarget.body).catch(() => undefined)
      const stats = await waitForValue(
        () => headerStats(chatTarget),
        (text) => /\$\s?\d/.test(text),
        15_000,
        "session cost to render before reload",
      )
      observed.push(`before: task-header-stats=${stats}`)
      await shoot("before")

      const hiddenRevision = fixture.setPolicy({
        kind: "document",
        configuration: { hide_session_dollar_values: true },
        maxAgeSeconds: 300,
      })
      await reloadPolicy(chatTarget, fixture, hiddenRevision)
      const hiddenStats = await waitForValue(
        () => headerStats(chatTarget),
        (text) => text.trim().length > 0 && !/\$\s?\d/.test(text),
        20_000,
        "session cost to disappear after /reload",
      )
      observed.push(`hidden: task-header-stats=${hiddenStats}`)
      await shoot("hidden")

      const restoredRevision = fixture.setPolicy({ kind: "document", maxAgeSeconds: 300 })
      await reloadPolicy(chatTarget, fixture, restoredRevision)
      const restoredStats = await waitForValue(
        () => headerStats(chatTarget),
        (text) => /\$\s?\d/.test(text),
        20_000,
        "session cost to reappear after /reload",
      )
      observed.push(`restored: task-header-stats=${restoredStats}`)
      await shoot("restored")
    } else if (revisionProbe) {
      const prompt = `E2E ${id}: policy revision probe`
      await sendPrompt(chatTarget.prompt, chatTarget.body, prompt)
      let after = ""
      const allowDeadline = Date.now() + 30_000
      while (Date.now() < allowDeadline) {
        const full = await bodyText(chatTarget.body)
        const index = full.lastIndexOf(prompt)
        after = index >= 0 ? full.slice(index) : full
        if (/one-time approval/i.test(after) && /Allow once/i.test(after)) break
        await Bun.sleep(200)
      }
      if (!/one-time approval/i.test(after) || !/Allow once/i.test(after)) {
        throw new Error(`Expected managed approval prompt before policy change; text:\n${after.slice(-1000)}`)
      }
      await shoot("prompt")
      const revised = fixture.setPolicy({
        kind: "document",
        layers: [{ schema_version: 2, tools: { read: "allow" } }],
        maxAgeSeconds: 300,
      })
      const clicked = await clickButton(chatTarget.body, "^Allow once$")
      if (!clicked) throw new Error("Allow once button was not clickable")
      const finalText = await waitForText(chatTarget.body, new RegExp(`Finished ${id}\\.`), 40_000, prompt)
      await waitForIdle(chatTarget.body).catch(() => undefined)
      const changed =
        /Organization permission policy changed before execution\. Retry the operation for a new authorization\./i
      if (!changed.test(finalText) && !changed.test(fixture.toolResults().join("\n"))) {
        throw new Error(
          `Expected changed-policy refusal; text:\n${finalText.slice(-1200)}; tool results=${fixture.toolResults().join(" | ").slice(-500)}`,
        )
      }
      if (!fixture.policyFetches().includes(revised)) {
        throw new Error(
          `Approval did not revalidate the policy to revision ${revised}; fetches=${JSON.stringify(fixture.policyFetches())}`,
        )
      }
      observed.push("policy revision changed while approval was pending; stale approval was refused")
      await shoot("result")
    } else if (unrestrictedProbe) {
      const shield = chatTarget.body.locator("button.prompt-status-button").first()
      const openShieldHint = async () => {
        await waitForValue(
          async () =>
            (await bounded(
              shield.getAttribute("aria-label").catch(() => ""),
              500,
              "",
            )) ?? "",
          (value) => value.trim().length > 0,
          10_000,
          "prompt shield label",
        )
        const visible = await bounded(
          shield.isVisible().catch(() => false),
          1_000,
          false,
        )
        if (visible) {
          await shield.hover({ force: true, timeout: 5_000 }).catch(() => undefined)
        } else {
          await chatTarget.body
            .locator("button.prompt-more-button")
            .first()
            .click({ timeout: 5_000 })
            .catch(() => undefined)
        }
      }
      const showUnrestricted = async () => {
        await openShieldHint()
        return await waitForValue(
          () => bodyText(chatTarget.body),
          (text) => /Your organization does not allow unrestricted mode\./i.test(text),
          10_000,
          "unrestricted-mode tooltip",
        )
      }
      const revoked = fixture.setPolicy({
        kind: "document",
        layers: [{ schema_version: 2, unrestricted_mode: "deny" }],
        maxAgeSeconds: 300,
      })
      await reloadPolicy(chatTarget, fixture, revoked)
      const restrictedText = await showUnrestricted()
      observed.push(`restricted: ${restrictedText.match(/Your organization does not allow unrestricted mode\./i)?.[0]}`)
      await shoot("restricted")
      await chatTarget.body
        .evaluate((element) => {
          element.ownerDocument.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
        })
        .catch(() => undefined)
      const restored = fixture.setPolicy({ kind: "document", maxAgeSeconds: 300 })
      await reloadPolicy(chatTarget, fixture, restored)
      await openShieldHint()
      const restoredText = await waitForValue(
        () => bodyText(chatTarget.body),
        (text) =>
          text.trim().length > 0 &&
          /Auto-approve is (enabled|disabled)\./i.test(text) &&
          !/Your organization does not allow unrestricted mode\./i.test(text),
        10_000,
        "auto-approve tooltip after /reload",
      )
      if (/Your organization does not allow unrestricted mode\./i.test(restoredText)) {
        throw new Error("Unrestricted-mode restriction remained in the reopened tooltip after /reload")
      }
      observed.push("restored: unrestricted-mode message cleared after /reload")
      await shoot("restored")
    }

    return {
      id,
      title,
      group: "RELOAD",
      result: "passed",
      attribution: "n/a (reload refresh verification)",
      expected,
      screenshots: shots,
      observed: observed.join("\n"),
    }
  } catch (error) {
    await shoot("failed")
    const stopped = aborted(runtime)
    if (error instanceof SetupError && !stopped) {
      if (shots.length) runtime.screenshots?.push(...shots)
      throw error
    }
    return {
      id,
      title,
      group: "RELOAD",
      result: stopped ? "not_run" : "failed",
      attribution: "n/a (reload refresh verification)",
      expected,
      screenshots: shots,
      observed: observed.join("\n"),
      error: stopped
        ? "Interrupted before completion"
        : error instanceof Error
          ? (error.stack ?? error.message)
          : String(error),
    }
  } finally {
    detach?.()
    runtime.logs?.push(join(runtime.reportDir, `${id}.log`))
    await cleanup({
      cli: runtime.cli,
      failures: runtime.cleanupFailures,
      editor,
      browser,
      stdout: stdoutPromise,
      stderr: stderrPromise,
      log: join(runtime.artifactDir, `${id}.log`),
      copyLogsFrom: root ? join(root, "user-data", "logs") : undefined,
      copyLogsTo: join(runtime.artifactDir, `${id}-vscode-logs`),
      fixture: fixtureRef,
      workspace: workspace || undefined,
      root,
      loggedIn,
    })
  }
}

export async function runSelection(selection: Selection, runtime: Runtime): Promise<CaseResult[]> {
  activeSignal = runtime.signal
  try {
    return await runSelected(selection, runtime)
  } finally {
    activeSignal = undefined
  }
}

type ChatTarget = Awaited<ReturnType<typeof chat>>

type HistoryProbeMessage = {
  type: string
  at: number
  org?: string | null
  local?: boolean
  blocked?: boolean
  source?: string
  sessionID?: string
  status?: string
  target?: string
  expiresAt?: number
}

type HistoryProbe = {
  marks: Array<{ label: string; at: number }>
  messages: HistoryProbeMessage[]
  shows: Array<{ text: string; phase: string; at: number }>
  profileOrg: string | null | undefined
}

const historySessions = {
  org: "ses_orgHistory0001",
  personal: "ses_personalHistory0001",
  denied: "ses_secondOrgHistory0001",
} as const

const historyCost = { org: 42.5, personal: 7.25, denied: 99 } as const

const historyTokens = {
  org: { input: 2_000_000, output: 1_500_000, reasoning: 0, cache: { read: 1_000, write: 200 } },
  personal: { input: 12_000, output: 8_000, reasoning: 0, cache: { read: 500, write: 100 } },
  denied: { input: 100, output: 50, reasoning: 0, cache: { read: 10, write: 5 } },
} as const

const historyText = {
  org: "Organization history answer.",
  personal: "Personal history answer.",
  denied: "Second org history answer.",
} as const

function cloudHistorySessions(): CloudSessionFixture[] {
  return [
    {
      id: historySessions.org,
      organization: organizationID,
      title: "Organization history",
      updatedAt: "2026-12-02T00:00:00.000Z",
      messages: [
        { id: "msg_org_user", role: "user", text: "Summarize organization history." },
        {
          id: "msg_org_assistant",
          role: "assistant",
          parentID: "msg_org_user",
          text: historyText.org,
          cost: historyCost.org,
          tokens: { ...historyTokens.org },
        },
      ],
    },
    {
      id: historySessions.personal,
      organization: null,
      title: "Personal history",
      updatedAt: "2026-12-03T00:00:00.000Z",
      messages: [
        { id: "msg_personal_user", role: "user", text: "Summarize personal history." },
        {
          id: "msg_personal_assistant",
          role: "assistant",
          parentID: "msg_personal_user",
          text: historyText.personal,
          cost: historyCost.personal,
          tokens: { ...historyTokens.personal },
        },
      ],
    },
    {
      id: historySessions.denied,
      organization: secondOrganizationID,
      title: "Second org history",
      updatedAt: "2026-12-01T00:00:00.000Z",
      messages: [
        { id: "msg_denied_user", role: "user", text: "Summarize second org history." },
        {
          id: "msg_denied_assistant",
          role: "assistant",
          parentID: "msg_denied_user",
          text: historyText.denied,
          cost: historyCost.denied,
          tokens: { ...historyTokens.denied },
        },
      ],
    },
  ]
}

function documentPolicy(hide?: boolean, maxAgeSeconds = 300): PolicyMode {
  return hide
    ? { kind: "document", configuration: { hide_session_dollar_values: true }, maxAgeSeconds }
    : { kind: "document", maxAgeSeconds }
}

async function headerCost(target: ChatTarget) {
  return await bounded(
    target.body.evaluate((element) => element.querySelector('[data-slot="task-header-stats"]')?.textContent ?? ""),
    1_200,
    "",
  )
}

async function taskTokens(target: ChatTarget) {
  return await bounded(
    target.body
      .locator(".task-header-tokens")
      .first()
      .innerText()
      .catch(() => ""),
    1_200,
    "",
  )
}

async function waitForHeader(target: ChatTarget, accept: (text: string) => boolean, timeout: number, label: string) {
  const deadline = Date.now() + timeout
  let latest = ""
  while (Date.now() < deadline) {
    latest = await headerCost(target)
    if (accept(latest)) return latest
    await Bun.sleep(150)
  }
  const text = await bodyText(target.body)
  throw new Error(`Timed out waiting for ${label} (${latest}); body:\n${text.slice(-1800)}`)
}

async function waitForTokens(target: ChatTarget, patterns: RegExp[], timeout: number, label: string) {
  const deadline = Date.now() + timeout
  let latest = ""
  while (Date.now() < deadline) {
    latest = await taskTokens(target)
    if (patterns.every((pattern) => pattern.test(latest))) return latest
    await Bun.sleep(150)
  }
  throw new Error(`Timed out waiting for tokens ${patterns.join(", ")} in ${label}; latest: ${latest}`)
}

async function hoverCostTooltip(target: ChatTarget) {
  const cost = target.body.locator('[data-slot="task-header-stats"] span').filter({ hasText: /\$/ }).first()
  await cost.waitFor({ state: "visible", timeout: 8_000 })
  await cost.hover({ force: true, timeout: 5_000 })
  const deadline = Date.now() + 10_000
  let text = ""
  while (Date.now() < deadline) {
    text = await bodyText(target.body)
    if (/Session cost/i.test(text)) return text
    await Bun.sleep(200)
  }
  throw new Error(`Cost tooltip did not render; body:\n${text.slice(-1200)}`)
}

async function paletteCommand(page: Page, label: string) {
  await page
    .locator(".monaco-workbench .part.statusbar")
    .first()
    .click({ position: { x: 4, y: 4 }, timeout: 3_000 })
    .catch(() => undefined)
  await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+P" : "Control+Shift+P")
  const input = page.locator(".quick-input-widget input").first()
  await input.waitFor({ state: "visible", timeout: 5_000 })
  const prefix = await input.inputValue().catch(() => ">")
  if (!prefix.startsWith(">")) await page.keyboard.type(">")
  await input.pressSequentially(label, { delay: 10 })
  await Bun.sleep(500)
  await page.keyboard.press("Enter")
  await Bun.sleep(900)
}

async function openHistoryPanel(page: Page, target: ChatTarget, mode: "sidebar" | "tab" = "sidebar") {
  if (
    await target.body
      .locator("#history-tab-cloud")
      .isVisible()
      .catch(() => false)
  )
    return
  if (mode === "tab") await paletteCommand(page, "Kilo Code: History")
  else await openCommand(page, "History")
  await target.body.locator("#history-tab-cloud").waitFor({ state: "visible", timeout: 15_000 })
}

async function openCloudTab(page: Page, target: ChatTarget, mode: "sidebar" | "tab" = "sidebar") {
  await openHistoryPanel(page, target, mode)
  await target.body.locator("#history-tab-cloud").click()
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    const selected = await target.body
      .locator("#history-tab-cloud")
      .getAttribute("aria-selected")
      .catch(() => "false")
    if (selected === "true") return
    await Bun.sleep(100)
  }
  throw new Error("Cloud history tab did not become selected")
}

async function waitCloudList(target: ChatTarget, fixture: ManagedPolicyFixture, organization: string | null) {
  const expected = organization?.toLowerCase() ?? null
  const deadline = Date.now() + 15_000
  let latest = ""
  while (Date.now() < deadline) {
    const calls = fixture.cloudCalls().filter((call) => call.procedure === "cliSessionsV2.list")
    const last = calls.at(-1)
    if (last && (last.organization ?? null) === expected && last.status !== 200) {
      throw new Error(`Cloud session list request failed for ${expected ?? "personal"}: HTTP ${last.status}`)
    }
    const text = await bounded(
      target.body
        .locator("#history-panel-cloud")
        .innerText()
        .catch(() => ""),
      800,
      "",
    )
    latest = text
    if (
      /Cloud sessions are temporarily unavailable|Sign in to Kilo|Authorize the selected organization|Update Kilo to a version that supports cloud sessions|does not have permission to view these cloud sessions|Kilo returned invalid cloud session data|These cloud sessions are no longer available/i.test(
        text,
      )
    ) {
      throw new Error(`Cloud session list failed for ${expected ?? "personal"}: ${text.slice(0, 300)}`)
    }
    if (
      last &&
      (last.organization ?? null) === expected &&
      last.status === 200 &&
      text.trim().length > 0 &&
      !/Loading/i.test(text)
    ) {
      return text
    }
    await Bun.sleep(150)
  }
  throw new Error(
    `Timed out waiting for cloud session list for ${expected ?? "personal"}; latest=${JSON.stringify(latest.slice(0, 300))}`,
  )
}

async function openCloudList(
  page: Page,
  target: ChatTarget,
  fixture: ManagedPolicyFixture,
  organization: string | null,
  mode: "sidebar" | "tab" = "sidebar",
) {
  await openCloudTab(page, target, mode)
  return await waitCloudList(target, fixture, organization)
}

async function selectCloudHistory(
  page: Page,
  target: ChatTarget,
  fixture: ManagedPolicyFixture,
  organization: string | null,
  id: string,
  marker: string,
  mode: "sidebar" | "tab" = "sidebar",
) {
  await openCloudList(page, target, fixture, organization, mode)
  const item = target.body.locator(`[data-slot="list-item"][data-key="${id}"]`).first()
  await item.waitFor({ state: "visible", timeout: 20_000 })
  const row = await item.innerText()
  await item.click()
  await waitForValue(
    () => bodyText(target.body),
    (text) => text.includes(marker),
    20_000,
    `cloud preview ${id}`,
  )
  await target.body.locator(".task-header-tokens").first().waitFor({ state: "visible", timeout: 10_000 })
  return row
}

async function cloudListHas(
  page: Page,
  target: ChatTarget,
  fixture: ManagedPolicyFixture,
  organization: string | null,
  id: string,
  mode: "sidebar" | "tab" = "sidebar",
) {
  await openCloudList(page, target, fixture, organization, mode)
  const item = target.body.locator(`[data-slot="list-item"][data-key="${id}"]`).first()
  return await item.isVisible().catch(() => false)
}

async function installHistoryProbe(target: ChatTarget) {
  await target.body.evaluate((root) => {
    const host = window as unknown as {
      __kiloHistoryProbe?: HistoryProbe & {
        phase?: string
        observer?: MutationObserver
        listener?: (event: MessageEvent) => void
        timers?: Array<ReturnType<typeof setTimeout>>
      }
    }
    const prior = host.__kiloHistoryProbe
    prior?.observer?.disconnect()
    if (prior?.listener) window.removeEventListener("message", prior.listener)
    for (const timer of prior?.timers ?? []) clearTimeout(timer)
    const probe = {
      marks: [],
      messages: [],
      shows: [],
      profileOrg: undefined,
      phase: "idle",
      observer: undefined,
      listener: undefined,
      timers: [],
    } as unknown as HistoryProbe & {
      phase?: string
      observer?: MutationObserver
      listener?: (event: MessageEvent) => void
      timers?: Array<ReturnType<typeof setTimeout>>
    }
    host.__kiloHistoryProbe = probe
    const stats = () => root.querySelector('[data-slot="task-header-stats"]')?.textContent ?? ""
    const record = (phase: string) => {
      const text = stats()
      if (/\$\s?\d/.test(text)) probe.shows.push({ text, phase, at: performance.now() })
    }
    const recordPending = () => {
      if (probe.phase !== "pending") return
      record("pending")
    }
    const recordHidden = () => {
      if (probe.phase !== "hidden") return
      record("hidden")
    }
    const schedule = (callback: () => void, delay: number) => {
      const timer = setTimeout(callback, delay)
      probe.timers?.push(timer)
    }
    const listener = (event: MessageEvent) => {
      const data = event.data as {
        type?: string
        data?: {
          currentOrgId?: string | null
          current_org_id?: string | null
          status?: string
          expiresAt?: number
        }
        local?: boolean
        blocked?: boolean
        source?: string
        sessionID?: string
        currentOrgId?: string | null
        current_org_id?: string | null
      }
      if (!data || typeof data !== "object" || !data.type) return
      if (data.type === "profileData") {
        const payload = data.data
        const org =
          payload && typeof payload === "object"
            ? (payload.currentOrgId ?? payload.current_org_id ?? null)
            : (data.currentOrgId ?? data.current_org_id ?? null)
        probe.profileOrg = org
        probe.messages.push({ type: data.type, at: performance.now(), org })
        return
      }
      if (data.type === "sessionDollarsInvalidated") {
        probe.phase = "pending"
        probe.messages.push({
          type: data.type,
          at: performance.now(),
          local: Boolean(data.local),
          blocked: Boolean(data.blocked),
        })
        schedule(recordPending, 0)
        schedule(recordPending, 120)
        return
      }
      if (data.type === "sessionDollarsLoaded") {
        const status = data.data?.status
        const next = status === "visible" ? "granted" : "hidden"
        if (next === "hidden") recordPending()
        probe.phase = next
        probe.messages.push({
          type: data.type,
          at: performance.now(),
          source: data.source,
          sessionID: data.sessionID,
          status,
          target: data.source && data.sessionID ? `${data.source}:${data.sessionID}` : undefined,
          expiresAt:
            typeof data.data?.expiresAt === "number" && Number.isFinite(data.data.expiresAt)
              ? data.data.expiresAt
              : undefined,
        })
        if (next === "hidden") {
          schedule(recordHidden, 0)
          schedule(recordHidden, 120)
        }
      }
    }
    window.addEventListener("message", listener)
    probe.listener = listener
    const observer = new MutationObserver(() => {
      recordPending()
      recordHidden()
    })
    observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true })
    probe.observer = observer
  })
}

async function probeMark(target: ChatTarget, label: string) {
  await target.body.evaluate((_root, value) => {
    const host = window as unknown as {
      __kiloHistoryProbe?: { marks: Array<{ label: string; at: number }>; phase?: string }
    }
    const probe = host.__kiloHistoryProbe
    if (!probe) return
    probe.marks.push({ label: value, at: performance.now() })
  }, label)
}

async function readHistoryProbe(target: ChatTarget): Promise<HistoryProbe> {
  return await target.body.evaluate(() => {
    const host = window as unknown as {
      __kiloHistoryProbe?: {
        marks: Array<{ label: string; at: number }>
        messages: HistoryProbeMessage[]
        shows: Array<{ text: string; phase: string; at: number }>
        profileOrg: string | null | undefined
      }
    }
    const probe = host.__kiloHistoryProbe
    if (!probe) return { marks: [], messages: [], shows: [], profileOrg: undefined }
    return {
      marks: [...probe.marks],
      messages: [...probe.messages],
      shows: [...probe.shows],
      profileOrg: probe.profileOrg,
    }
  })
}

async function awaitInvalidation(target: ChatTarget, timeout = 12_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const probe = await readHistoryProbe(target)
    const mark = probe.marks.at(-1)?.at
    if (
      mark !== undefined &&
      probe.messages.some((entry) => entry.at >= mark && entry.type === "sessionDollarsInvalidated")
    ) {
      return probe
    }
    await Bun.sleep(150)
  }
  throw new Error("No sessionDollarsInvalidated message observed after probe mark")
}

async function waitForDollarDecision(
  target: ChatTarget,
  options: {
    since?: number
    source?: string
    sessionID?: string
    status?: string
    requireInvalidation?: boolean
    timeout?: number
  } = {},
) {
  const deadline = Date.now() + (options.timeout ?? 15_000)
  while (Date.now() < deadline) {
    const probe = await readHistoryProbe(target)
    const mark = options.since ?? probe.marks.at(-1)?.at ?? 0
    const invalidatedAt =
      options.requireInvalidation === false
        ? mark
        : probe.messages.find((entry) => entry.type === "sessionDollarsInvalidated" && entry.at >= mark)?.at
    if (invalidatedAt === undefined) {
      await Bun.sleep(150)
      continue
    }
    const match = probe.messages
      .filter(
        (entry) =>
          entry.type === "sessionDollarsLoaded" &&
          entry.at >= invalidatedAt &&
          (!options.source || entry.source === options.source) &&
          (!options.sessionID || entry.sessionID === options.sessionID) &&
          (!options.status || entry.status === options.status),
      )
      .at(-1)
    if (match) return { probe, loaded: match }
    await Bun.sleep(150)
  }
  const probe = await readHistoryProbe(target)
  const latest = probe.messages
    .filter((entry) => entry.at >= (options.since ?? 0))
    .map((entry) => `${entry.type}:${entry.source ?? ""}:${entry.sessionID ?? ""}=${entry.status ?? ""}`)
  throw new Error(
    `Timed out waiting for dollar decision ${options.status ?? "any"} (${options.source ?? "any"}/${options.sessionID ?? "any"}); messages=${JSON.stringify(latest.slice(-8))}`,
  )
}

async function findCorePids(home: string) {
  const markers = [`KILO_TEST_HOME=${home}`, `HOME=${home}`]
  const matches = (argv: string[], env: string[]) => {
    const base = argv.at(0)?.split(/[\\/]/).at(-1) ?? ""
    if (!/^kilo(?:\.exe)?$/i.test(base)) return false
    if (!argv.slice(1).includes("serve")) return false
    return markers.some((marker) => env.includes(marker))
  }
  if (process.platform === "linux") {
    const pids: number[] = []
    for (const entry of readdirSync("/proc")) {
      if (!/^\d+$/.test(entry)) continue
      try {
        const cmd = readFileSync(`/proc/${entry}/cmdline`, "utf8").split("\0").filter(Boolean)
        if (!cmd.length) continue
        const env = readFileSync(`/proc/${entry}/environ`, "utf8").split("\0").filter(Boolean)
        if (matches(cmd, env)) pids.push(Number(entry))
      } catch {
        continue
      }
    }
    return pids
  }
  if (process.platform === "darwin") {
    const ps = await command("ps", ["-E", "-ww", "-axo", "pid=,command="], { allowFailure: true })
    if (ps.exit !== 0) return []
    return ps.stdout.flatMap((line) => {
      const trimmed = line.trim()
      const space = trimmed.indexOf(" ")
      if (space < 1) return []
      const pid = Number(trimmed.slice(0, space))
      if (!Number.isFinite(pid)) return []
      const tokens = trimmed
        .slice(space + 1)
        .split(/\s+/)
        .filter(Boolean)
      const envStart = tokens.findIndex((token) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(token))
      if (envStart < 1) return []
      const argv = tokens.slice(0, envStart)
      const env = tokens.slice(envStart)
      return matches(argv, env) ? [pid] : []
    })
  }
  return []
}

function staleFlash(probe: HistoryProbe, since: number, label: string, requireInvalidation: boolean) {
  const messages = probe.messages.filter((entry) => entry.at >= since)
  const invalidated = messages.find((entry) => entry.type === "sessionDollarsInvalidated")
  const shows = probe.shows.filter((entry) => entry.at >= since)
  if (requireInvalidation && !invalidated) {
    throw new Error(`No sessionDollarsInvalidated message observed for ${label}; messages: ${JSON.stringify(messages)}`)
  }
  if (shows.length) {
    throw new Error(`Stale dollar amount rendered during ${label}: ${JSON.stringify(shows)}`)
  }
  const loaded = messages
    .filter((entry) => entry.type === "sessionDollarsLoaded")
    .map((entry) => `${entry.source ?? ""}:${entry.sessionID ?? ""}=${entry.status ?? ""}`)
  return { invalidated: Boolean(invalidated), loaded, messages }
}

async function waitForProfileOrg(target: ChatTarget, org: string | null, timeout: number, label: string) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const probe = await readHistoryProbe(target)
    if (probe.profileOrg !== undefined && (probe.profileOrg?.toLowerCase() ?? null) === (org?.toLowerCase() ?? null)) {
      return probe
    }
    await Bun.sleep(150)
  }
  throw new Error(`Timed out waiting for profile organization ${org ?? "personal"} (${label})`)
}

async function findProfileFrame(browser: Browser, timeout = 15_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    for (const frame of frames(browser)) {
      const text = await bounded(
        frame
          .locator("body")
          .innerText()
          .catch(() => ""),
        600,
        "",
      )
      if (!/Organization policy|ORGANIZATION POLICY|Personal Account/i.test(text)) continue
      const trigger = frame.locator('[aria-label="Organization policy"]').first()
      if (
        await bounded(
          trigger.isVisible().catch(() => false),
          600,
          false,
        )
      ) {
        return { frame, trigger, body: frame.locator("body") }
      }
    }
    await Bun.sleep(200)
  }
  throw new Error("Profile organization selector did not render")
}

async function switchOrganization(
  page: Page,
  browser: Browser,
  fixture: ManagedPolicyFixture,
  target: ChatTarget,
  name: string,
  expectedOrg: string | null,
) {
  await openCommand(page, "Profile")
  const profile = await findProfileFrame(browser)
  const browserLog = fixture.env.KILO_FAKE_BROWSER_LOG
  rmSync(browserLog, { force: true })
  await profile.trigger.click({ timeout: 5_000 })
  const option = profile.frame
    .locator('[role="option"], [data-slot="select-select-item"]')
    .filter({ hasText: name })
    .first()
  await option.waitFor({ state: "visible", timeout: 10_000 })
  await option.click({ timeout: 5_000 })
  const deadline = Date.now() + 30_000
  let authorized = false
  while (Date.now() < deadline) {
    const probe = await readHistoryProbe(target)
    if (
      probe.profileOrg !== undefined &&
      (probe.profileOrg?.toLowerCase() ?? null) === (expectedOrg?.toLowerCase() ?? null)
    ) {
      await Bun.sleep(400)
      const text = await bounded(
        profile.body.innerText().catch(() => ""),
        1_000,
        "",
      )
      if (/Could not confirm|not approved|Browser approval expired|Too many organization/i.test(text)) {
        throw new Error(`Organization switch to ${name} failed: ${text.slice(0, 1200)}`)
      }
      return text
    }
    if (!authorized && existsSync(browserLog)) {
      const url = readFileSync(browserLog, "utf8").trim()
      if (url) {
        authorized = true
        const callback = fixture.authorizeBrowser(url, "approve")
        const response = await fetch(callback)
        if (!response.ok) throw new Error(`Organization callback returned HTTP ${response.status}`)
      }
    }
    await Bun.sleep(200)
  }
  const text = await bounded(
    profile.body.innerText().catch(() => ""),
    1_000,
    "",
  )
  throw new Error(`Timed out switching organization to ${name}; profile:\n${text.slice(0, 1500)}`)
}

async function clearTargetToasts(target: ChatTarget) {
  const buttons = target.body.locator('[data-slot="toast-close-button"]')
  const count = await bounded(
    buttons.count().catch(() => 0),
    300,
    0,
  )
  for (let index = 0; index < count; index++) {
    const button = buttons.nth(index)
    if (
      await bounded(
        button.isVisible().catch(() => false),
        300,
        false,
      )
    ) {
      await button.click({ timeout: 500 }).catch(() => undefined)
    }
  }
  await Bun.sleep(250)
}

async function deniedCloudImport(page: Page, target: ChatTarget, fixture: ManagedPolicyFixture, id: string) {
  await openCloudTab(page, target)
  await clearTargetToasts(target)
  const before = fixture.cloudCalls().length
  const button = target.body.locator(".history-import-btn").first()
  await button.waitFor({ state: "visible", timeout: 10_000 })
  await button.click()
  const input = target.body.locator('[data-component="dialog"] input, [role="dialog"] input').first()
  await input.waitFor({ state: "visible", timeout: 10_000 })
  await input.fill(id)
  await input.press("Enter")
  const toast = target.body
    .locator('[data-component="toast"]')
    .filter({ hasText: /Failed to import cloud session|does not have permission/i })
    .first()
  await toast.waitFor({ state: "visible", timeout: 15_000 })
  const calls = fixture.cloudCalls().slice(before)
  if (!calls.some((call) => call.procedure === "cliSessionsV2.getSessionMessages" && call.sessionID === id)) {
    throw new Error(
      `Denied Cloud import ${id} did not issue a new scoped getSessionMessages request: ${JSON.stringify(calls)}`,
    )
  }
  return {
    text: await bounded(
      toast.innerText().catch(() => ""),
      1_200,
      "",
    ),
    calls,
  }
}

async function openUsageDetail(target: ChatTarget) {
  const trigger = target.body.locator(".task-header-usage-trigger").first()
  await trigger.waitFor({ state: "visible", timeout: 10_000 })
  const detail = target.body.locator(".task-header-usage-detail").first()
  if (
    !(await bounded(
      detail.isVisible().catch(() => false),
      500,
      false,
    ))
  ) {
    await trigger.click()
  }
  await detail.waitFor({ state: "visible", timeout: 8_000 })
  return detail
}

async function exportWarning(page: Page, target: ChatTarget, timeout = 5_000) {
  const logs: string[] = []
  const listener = (message: { text(): string }) => logs.push(message.text())
  page.on("console", listener)
  try {
    await target.prompt.fill("")
    await target.prompt.pressSequentially("/export")
    await target.prompt.press("Enter")
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      if (logs.some((line) => /Cannot export cloud session transcript/i.test(line))) break
      await Bun.sleep(100)
    }
    return logs
  } finally {
    page.off("console", listener)
  }
}

async function runCloudHistoryScenario(scenario: CloudHistoryScenario, runtime: Runtime): Promise<CaseResult> {
  const log = join(runtime.artifactDir, `${scenario.id}.log`)
  const shots: string[] = []
  const observed: string[] = []
  let root: string | undefined
  let home = ""
  let workspace = ""
  let userData = ""
  let fixtureRef: ManagedPolicyFixture | undefined
  let editor: Bun.Subprocess | undefined
  let browser: Browser | undefined
  let stdoutPromise: Promise<string> | undefined
  let stderrPromise: Promise<string> | undefined
  let detach: (() => void) | undefined
  let page: Page | undefined
  let loggedIn = false

  const clearToasts = async () => {
    if (!browser) return
    for (const frame of frames(browser)) {
      const buttons = frame.locator('[data-slot="toast-close-button"]')
      const count = await bounded(
        buttons.count().catch(() => 0),
        300,
        0,
      )
      for (let index = 0; index < count; index++) {
        const button = buttons.nth(index)
        if (
          await bounded(
            button.isVisible().catch(() => false),
            300,
            false,
          )
        ) {
          await button.click({ timeout: 500 }).catch(() => undefined)
        }
      }
    }
    await Bun.sleep(250)
  }

  const shoot = async (suffix: string) => {
    if (!page) return
    if (!suffix.includes("denied")) await clearToasts()
    const name = `${scenario.id}${suffix}.png`
    const file = join(runtime.artifactDir, name)
    rmSync(file, { force: true })
    await page.screenshot({ path: file, fullPage: true, animations: "disabled" }).catch(() => undefined)
    if (existsSync(file)) shots.push(join(runtime.reportDir, name))
  }

  const captureFailure = async () => {
    if (!page) return
    const name = `${scenario.id}-failed.png`
    const file = join(runtime.artifactDir, name)
    rmSync(file, { force: true })
    await page.screenshot({ path: file, fullPage: true, animations: "disabled" }).catch(() => undefined)
    if (existsSync(file)) shots.push(join(runtime.reportDir, name))
  }

  const boot = async () => {
    const fixture = fixtureRef
    if (!fixture) throw new SetupError("Managed-policy fixture did not start")
    const debug = await port()
    const launched = launch(runtime, { workspace, userData, debug, env: fixture.env })
    editor = launched.editor
    stdoutPromise = launched.stdout
    stderrPromise = launched.stderr
    detach?.()
    detach = bindAbort(runtime, launched.editor, () => browser)
    browser = await connect(debug, { launched, log, signal: runtime.signal })
    page = await workbench(browser)
    await openKilo(page)
    const target = await chat(browser, 60_000)
    await completeOnboarding(target.body)
    await waitForConnectedPrompt(target.prompt)
    return { page, target }
  }

  const closeEditors = async () => {
    if (!page) return
    await paletteCommand(page, "View: Close All Editors")
  }

  const reboot = async () => {
    await closeEditors()
    const oldEditor = editor
    const oldBrowser = browser
    editor = undefined
    browser = undefined
    detach?.()
    detach = undefined
    if (oldEditor) {
      const exited = await stop(oldEditor, oldBrowser)
      if (!exited) throw new Error("VS Code editor did not exit during restore")
    } else if (oldBrowser) {
      await Promise.race([oldBrowser.close().catch(() => undefined), Bun.sleep(2_000)])
    }
    return await boot()
  }

  try {
    if (
      process.platform === "win32" &&
      (scenario.id === "HIST-01-org-history-visibility" || scenario.id === "HIST-02-org-history-scope-reconnect-expiry")
    ) {
      throw new Blocking(
        "Organization switch and process-control HIST scenarios require the POSIX browser shim and /proc support",
      )
    }
    root = realpathSync(mkdtempSync(join(tmpdir(), `${scenario.id}-`)))
    home = join(root, "home")
    workspace = join(root, "workspace")
    userData = join(root, "user-data")
    const extensions = join(root, "extensions")
    for (const path of [
      home,
      workspace,
      userData,
      extensions,
      join(userData, "User"),
      join(home, "config"),
      join(home, "cache"),
      join(home, "state"),
      join(home, "data"),
    ]) {
      mkdirSync(path, { recursive: true })
    }
    initialize(workspace, root)
    writeSettings(userData)
    const fixture = startManagedPolicyFixture({ home, workspace, options: { multiOrganization: true } })
    fixtureRef = fixture
    fixture.setCloudSessions(cloudHistorySessions())
    fixture.setPolicy(documentPolicy(false, 300))
    await enroll(runtime.cli, fixture, workspace, runtime.signal)
    if (stopped()) throw new Error("Interrupted")
    loggedIn = true
    clearPolicyCache(home)
    let current = await boot()
    if (scenario.id === "HIST-01-org-history-visibility") {
      const target = current.target
      await waitForModel(target.body)
      fixture.setScript([
        {
          kind: "text",
          text: "Neutral local control complete.",
          usage: { input: 2_000_000, output: 1_500_000 },
        },
      ])
      await installHistoryProbe(target)
      await sendPrompt(target.prompt, target.body, "E2E HIST-01 neutral local control")
      await waitForText(target.body, /Neutral local control complete\./)
      await waitForIdle(target.body)
      await waitForHeader(target, (text) => /\$5,000\.00/.test(text), 20_000, "local neutral dollar amount")
      await waitForTokens(target, [/Tokens/, /2\.0M/, /1\.5M/], 10_000, "local neutral tokens")
      await hoverCostTooltip(target)
      const localAccessibility = await target.body.evaluate((root) => {
        const search = root.querySelector('[data-slot="task-header-stats"] button[aria-label]')
        const stat = root.querySelector('[data-slot="task-header-stats"]')
        return {
          buttons: [...root.querySelectorAll('[data-slot="task-header-stats"] button')].map((button) => ({
            label: button.getAttribute("aria-label"),
            pressed: button.getAttribute("aria-pressed"),
          })),
          hasStats: Boolean(stat),
          searchLabel: search?.getAttribute("aria-label") ?? null,
        }
      })
      observed.push(
        `local neutral control: $5,000.00, tokens visible, tooltip Session cost, accessibility=${JSON.stringify(localAccessibility)}`,
      )
      const localDetail = await openUsageDetail(target)
      const localDetailText = await waitForValue(
        async () =>
          await bounded(
            localDetail.innerText().catch(() => ""),
            800,
            "",
          ),
        (text) => /\$5,000/.test(text) && /In 2,000,000/.test(text),
        8_000,
        "local usage summary cost and tokens",
      )
      observed.push(`local usage summary expanded: ${localDetailText.replace(/\s+/g, " ").slice(0, 160)}`)
      await shoot("-local-neutral")

      await openCloudList(current.page, target, fixture, organizationID)
      const tabs = await target.body.evaluate((root) => {
        const tablist = root.querySelector('[role="tablist"]')
        const tab = root.querySelector("#history-tab-cloud")
        return {
          listLabel: tablist?.getAttribute("aria-label") ?? null,
          selected: tab?.getAttribute("aria-selected") ?? null,
          status: root.querySelector('[role="status"][aria-live="polite"]') !== null,
          search: root.querySelector("input[placeholder]")?.getAttribute("placeholder") ?? null,
        }
      })
      observed.push(`cloud tab accessibility=${JSON.stringify(tabs)}`)
      const row = await selectCloudHistory(
        current.page,
        target,
        fixture,
        organizationID,
        historySessions.org,
        historyText.org,
      )
      observed.push(`cloud history row=${JSON.stringify(row)}`)
      await waitForHeader(target, (text) => /\$42\.50/.test(text), 20_000, "permitted organization history amount")
      await waitForTokens(target, [/Tokens/, /2\.0M/, /1\.5M/, /cache 1\.0K/], 10_000, "organization history tokens")
      await hoverCostTooltip(target)
      observed.push("organization history permitted: $42.50 and tokens visible with Session cost tooltip")
      await shoot("-org-permitted")

      const logs = await exportWarning(current.page, target)
      const refused = logs.some((line) => /Cannot export cloud session transcript/i.test(line))
      if (!refused) {
        throw new Error(`Cloud transcript export was not refused; console=${JSON.stringify(logs.slice(0, 8))}`)
      }
      observed.push(`cloud export refused with warning; console=${JSON.stringify(logs.slice(0, 5))}`)

      const orgExports = () => fixture.cloudExports().filter((entry) => entry.sessionID === historySessions.org)
      const rawBefore = orgExports()
        .map((entry) => JSON.stringify(entry.payload))
        .at(-1)
      if (!rawBefore) throw new Error("Cloud export was not served for the organization history preview")

      await probeMark(target, "policy-restricted")
      const exportCountBefore = orgExports().length
      const restrictedRevision = fixture.setPolicy(documentPolicy(true, 300))
      await reloadPolicy(target, fixture, restrictedRevision)
      const restrictedInvalidation = await awaitInvalidation(target)
      const restrictedMark = restrictedInvalidation.marks.at(-1)?.at ?? 0
      const restrictedDecision = await waitForDollarDecision(target, {
        since: restrictedMark,
        source: "cloud",
        sessionID: historySessions.org,
        status: "restricted",
        timeout: 20_000,
      })
      await waitForValue(
        () => orgExports().length,
        (count) => count > exportCountBefore,
        20_000,
        "fresh restricted organization preview export",
      )
      await waitForHeader(target, (text) => !/\$\s?\d/.test(text), 25_000, "restricted organization amount hidden")
      await waitForTokens(target, [/Tokens/, /2\.0M/, /1\.5M/], 10_000, "restricted organization tokens")
      if (/\$\s?\d/.test(await headerCost(target)))
        throw new Error("Restricted organization policy rendered a dollar amount")
      const restrictedProbe = await readHistoryProbe(target)
      const guard = staleFlash(restrictedProbe, restrictedMark, "restricted policy change", true)
      observed.push(
        `restricted counterpart: decision=${restrictedDecision.loaded.status}, freshPreviewExports=${orgExports().length - exportCountBefore}, amount hidden, tokens visible, invalidated=${guard.invalidated}, loaded=${JSON.stringify(guard.loaded)}, staleFlash=false, policyRevision=${restrictedRevision}`,
      )
      if (!orgExports().every((entry) => JSON.stringify(entry.payload) === rawBefore)) {
        throw new Error("Raw cloud export changed across the restricted policy")
      }
      observed.push("raw cloud export cost/tokens unchanged across restricted policy")
      await shoot("-org-restricted")

      await probeMark(target, "policy-neutral-restore")
      const restoreRevision = fixture.setPolicy(documentPolicy(false, 300))
      await reloadPolicy(target, fixture, restoreRevision)
      const restoreInvalidation = await awaitInvalidation(target)
      const restoreMark = restoreInvalidation.marks.at(-1)?.at ?? 0
      const restoreDecision = await waitForDollarDecision(target, {
        since: restoreMark,
        source: "cloud",
        sessionID: historySessions.org,
        status: "visible",
        timeout: 20_000,
      })
      await waitForHeader(target, (text) => /\$42\.50/.test(text), 25_000, "restored neutral organization amount")
      await waitForTokens(target, [/Tokens/, /2\.0M/, /1\.5M/], 10_000, "restored neutral organization tokens")
      if (!orgExports().every((entry) => JSON.stringify(entry.payload) === rawBefore)) {
        throw new Error("Raw cloud export changed across neutral policy restore")
      }
      observed.push(
        `neutral policy restore: decision=${restoreDecision.loaded.status}, identical $42.50 restored and raw export/accounting unchanged`,
      )

      await probeMark(target, "switch-personal")
      await switchOrganization(current.page, browser!, fixture, target, "Personal Account", null)
      await waitForHeader(
        target,
        (text) => !/\$\s?\d/.test(text),
        25_000,
        "personal selection clears org preview amount",
      )
      const switchProbe = await awaitInvalidation(target)
      const switchMark = switchProbe.marks.at(-1)?.at ?? 0
      const switchGuard = staleFlash(switchProbe, switchMark, "organization switch to personal", true)
      const orgListedInPersonal = await cloudListHas(current.page, target, fixture, null, historySessions.org)
      if (orgListedInPersonal) throw new Error("Organization session remained listed under Personal Account")
      observed.push(
        `organization switch to personal: org preview cleared with no stale amount, tokens only on permitted reads, invalidated=${switchGuard.invalidated}, staleFlash=false`,
      )
      await selectCloudHistory(current.page, target, fixture, null, historySessions.personal, historyText.personal)
      await waitForHeader(target, (text) => /\$7\.25/.test(text), 20_000, "personal history amount")
      await waitForTokens(target, [/Tokens/, /12\.0K/, /8\.0K/], 10_000, "personal history tokens")
      observed.push("positive personal control: personal cloud history shows $7.25 and tokens")
      await shoot("-personal-permitted")

      const personalDenied = await deniedCloudImport(current.page, target, fixture, historySessions.org)
      const personalDeniedCall = personalDenied.calls.find(
        (call) =>
          call.procedure === "cliSessionsV2.getSessionMessages" &&
          call.sessionID === historySessions.org &&
          call.organization === null &&
          call.status === 403,
      )
      if (
        !personalDeniedCall ||
        !/Failed to import cloud session|does not have permission/i.test(personalDenied.text)
      ) {
        throw new Error("Direct organization-session import under Personal Account was not explicitly denied")
      }
      observed.push(
        `personal denied direct read: fresh import refused with status=${personalDeniedCall.status} under personal scope and fresh permission toast`,
      )

      await probeMark(target, "switch-org-return")
      await switchOrganization(current.page, browser!, fixture, target, "Managed Policy E2E", organizationID)
      const returnProbe = await awaitInvalidation(target)
      const returnMark = returnProbe.marks.at(-1)?.at ?? 0
      staleFlash(returnProbe, returnMark, "organization switch back", true)
      const personalListedInOrg = await cloudListHas(
        current.page,
        target,
        fixture,
        organizationID,
        historySessions.personal,
      )
      if (!personalListedInOrg) throw new Error("Personal session missing from organization-visible list")
      const deniedResult = await deniedCloudImport(current.page, target, fixture, historySessions.denied)
      const deniedMatch = deniedResult.text.match(
        /Failed to import cloud session|does not have permission to access these cloud sessions/gi,
      )
      const deniedCall = deniedResult.calls.find(
        (call) =>
          call.sessionID === historySessions.denied &&
          call.procedure === "cliSessionsV2.getSessionMessages" &&
          call.organization === organizationID.toLowerCase() &&
          call.status === 403,
      )
      if (!deniedCall) {
        throw new Error(
          `Denied cloud read did not hit the scoped tRPC refusal: ${JSON.stringify(deniedResult.calls.slice(-6))}`,
        )
      }
      if (/^\$\s?\d/m.test(await headerCost(target))) throw new Error("Denied import displayed a dollar amount")
      observed.push(
        `denied read: fresh import refused with ${JSON.stringify(deniedMatch)}, status=${deniedCall.status}, no dollar amount, historyCall=${JSON.stringify(deniedCall)}`,
      )
      await shoot("-denied")

      await selectCloudHistory(current.page, target, fixture, organizationID, historySessions.org, historyText.org)
      await waitForHeader(target, (text) => /\$42\.50/.test(text), 20_000, "org history permitted after denied attempt")
      await waitForTokens(target, [/Tokens/, /2\.0M/, /1\.5M/], 10_000, "org history tokens after denied attempt")
      observed.push("organization history returns to permitted $42.50 after denied attempt")

      const existingFrames = frames(browser!)
      await paletteCommand(current.page, "Kilo Code: Open in Tab")
      const editorTarget = await chat(browser!, 20_000, existingFrames)
      await completeOnboarding(editorTarget.body)
      await waitForConnectedPrompt(editorTarget.prompt)
      await paletteCommand(current.page, "Kilo Code: History")
      await editorTarget.body.locator("#history-tab-cloud").waitFor({ state: "visible", timeout: 15_000 })
      await selectCloudHistory(
        current.page,
        editorTarget,
        fixture,
        organizationID,
        historySessions.org,
        historyText.org,
        "tab",
      )
      await waitForHeader(editorTarget, (text) => /\$42\.50/.test(text), 20_000, "editor permitted organization amount")
      await waitForTokens(editorTarget, [/Tokens/, /2\.0M/, /1\.5M/], 10_000, "editor organization tokens")
      await installHistoryProbe(editorTarget)
      observed.push("editor tab permitted organization history: $42.50 and tokens visible")
      await shoot("-editor-permitted")

      await probeMark(target, "editor-policy-restricted")
      await probeMark(editorTarget, "editor-policy-restricted")
      const editorRestricted = fixture.setPolicy(documentPolicy(true, 300))
      await reloadPolicy(target, fixture, editorRestricted)
      await waitForHeader(
        target,
        (text) => !/\$\s?\d/.test(text),
        25_000,
        "sidebar restricted amount hidden with editor",
      )
      await waitForHeader(editorTarget, (text) => !/\$\s?\d/.test(text), 25_000, "editor restricted amount hidden")
      await waitForTokens(editorTarget, [/Tokens/, /2\.0M/, /1\.5M/], 10_000, "editor restricted tokens")
      const sidebarProbe = await awaitInvalidation(target)
      const sidebarMark = sidebarProbe.marks.at(-1)?.at ?? 0
      const sidebarDecision = await waitForDollarDecision(target, {
        since: sidebarMark,
        source: "cloud",
        sessionID: historySessions.org,
        status: "restricted",
        timeout: 20_000,
      })
      const sidebarGuard = staleFlash(await readHistoryProbe(target), sidebarMark, "sidebar editor restricted", true)
      const editorProbe = await awaitInvalidation(editorTarget)
      const editorMark = editorProbe.marks.at(-1)?.at ?? 0
      const editorDecision = await waitForDollarDecision(editorTarget, {
        since: editorMark,
        source: "cloud",
        sessionID: historySessions.org,
        status: "restricted",
        timeout: 20_000,
      })
      const editorGuard = staleFlash(await readHistoryProbe(editorTarget), editorMark, "editor restricted policy", true)
      observed.push(
        `editor restricted policy: sidebar decision=${sidebarDecision.loaded.status}, editor decision=${editorDecision.loaded.status}, amount hidden in both, tokens visible, sidebar invalidated=${sidebarGuard.invalidated}, editor invalidated=${editorGuard.invalidated}, staleFlash=false`,
      )
      await shoot("-editor-restricted")

      await probeMark(target, "editor-policy-neutral")
      await probeMark(editorTarget, "editor-policy-neutral")
      const editorNeutral = fixture.setPolicy(documentPolicy(false, 300))
      await reloadPolicy(target, fixture, editorNeutral)
      const sidebarNeutralInvalidation = await awaitInvalidation(target)
      const sidebarNeutralMark = sidebarNeutralInvalidation.marks.at(-1)?.at ?? 0
      await waitForDollarDecision(target, {
        since: sidebarNeutralMark,
        source: "cloud",
        sessionID: historySessions.org,
        status: "visible",
        timeout: 20_000,
      })
      const editorNeutralInvalidation = await awaitInvalidation(editorTarget)
      const editorNeutralMark = editorNeutralInvalidation.marks.at(-1)?.at ?? 0
      await waitForDollarDecision(editorTarget, {
        since: editorNeutralMark,
        source: "cloud",
        sessionID: historySessions.org,
        status: "visible",
        timeout: 20_000,
      })
      await waitForHeader(editorTarget, (text) => /\$42\.50/.test(text), 25_000, "editor neutral amount restored")
      await waitForHeader(
        target,
        (text) => /\$42\.50/.test(text),
        25_000,
        "sidebar neutral amount restored with editor",
      )
      observed.push("editor neutral restore: identical $42.50 restored in sidebar and editor (accounting unchanged)")
    } else if (scenario.id === "HIST-02-org-history-scope-reconnect-expiry") {
      const target = current.target
      await installHistoryProbe(target)
      await selectCloudHistory(current.page, target, fixture, organizationID, historySessions.org, historyText.org)
      await waitForHeader(target, (text) => /\$42\.50/.test(text), 20_000, "initial organization history amount")
      await waitForTokens(target, [/Tokens/, /2\.0M/, /1\.5M/], 10_000, "initial organization history tokens")

      await probeMark(target, "switch-second-org")
      await switchOrganization(
        current.page,
        browser!,
        fixture,
        target,
        "Managed Policy Second Org",
        secondOrganizationID,
      )
      await waitForHeader(target, (text) => !/\$\s?\d/.test(text), 25_000, "second org clears first org preview amount")
      const orgProbe = await awaitInvalidation(target)
      const orgMark = orgProbe.marks.at(-1)?.at ?? 0
      const orgGuard = staleFlash(orgProbe, orgMark, "organization switch to second org", true)
      observed.push(
        `organization switch to second org: previous org preview cleared with no stale amount, invalidated=${orgGuard.invalidated}, staleFlash=false`,
      )
      await selectCloudHistory(
        current.page,
        target,
        fixture,
        secondOrganizationID,
        historySessions.denied,
        historyText.denied,
      )
      await waitForHeader(target, (text) => /\$99\.00/.test(text), 20_000, "second org permitted amount")
      await waitForTokens(target, [/Tokens/, /100/, /50/], 10_000, "second org tokens")
      observed.push("second organization history permitted: $99.00 and tokens visible")
      await shoot("-second-org-permitted")

      await probeMark(target, "switch-org-back")
      await switchOrganization(current.page, browser!, fixture, target, "Managed Policy E2E", organizationID)
      await waitForHeader(
        target,
        (text) => !/\$\s?\d/.test(text),
        25_000,
        "returning org clears second org preview amount",
      )
      const backProbe = await awaitInvalidation(target)
      const backMark = backProbe.marks.at(-1)?.at ?? 0
      staleFlash(backProbe, backMark, "organization switch back", true)
      await selectCloudHistory(current.page, target, fixture, organizationID, historySessions.org, historyText.org)
      await waitForHeader(target, (text) => /\$42\.50/.test(text), 20_000, "restored org amount after switch back")
      observed.push("organization switch back: first org history $42.50 restored")

      await probeMark(target, "policy-expiry")
      const expiryRevision = fixture.setPolicy(documentPolicy(false, 8))
      await reloadPolicy(target, fixture, expiryRevision)
      const expiryInvalidation = await awaitInvalidation(target)
      const expiryMark = expiryInvalidation.marks.at(-1)?.at ?? 0
      const freshDecision = await waitForDollarDecision(target, {
        since: expiryMark,
        source: "cloud",
        sessionID: historySessions.org,
        status: "visible",
        timeout: 20_000,
      })
      const expiresAt = freshDecision.loaded.expiresAt
      if (expiresAt === undefined || !Number.isFinite(expiresAt)) {
        throw new Error("Fresh expiry decision did not include a finite expiresAt")
      }
      const remaining = expiresAt - Date.now()
      if (remaining <= 2_500 || remaining > 8_500) {
        throw new Error(`Unexpected policy expiry window: ${Math.round(remaining)}ms`)
      }
      fixture.setPolicy({ kind: "unavailable" })
      const holdMs = Math.max(1_000, remaining - 1_000)
      await Bun.sleep(holdMs)
      if (!/\$42\.50/.test(await headerCost(target))) {
        throw new Error(
          `Short-lived policy amount hid prematurely after ${Math.round(holdMs)}ms of a ${Math.round(remaining)}ms window`,
        )
      }
      const expiredDecision = await waitForDollarDecision(target, {
        since: expiryMark,
        source: "cloud",
        sessionID: historySessions.org,
        status: "unavailable",
        timeout: 25_000,
      })
      await waitForHeader(target, (text) => !/\$\s?\d/.test(text), 25_000, "expired policy hides amount")
      await waitForTokens(target, [/Tokens/, /2\.0M/, /1\.5M/], 10_000, "expired policy keeps tokens")
      if (/\$\s?\d/.test(await headerCost(target))) throw new Error("Expired policy still rendered a dollar amount")
      observed.push(
        `policy expiry: fresh decision=${freshDecision.loaded.status} stayed visible for ${Math.round(holdMs)}ms of the ${Math.round(remaining)}ms expiry window, then decision=${expiredDecision.loaded.status} hid it after max age while tokens remained visible`,
      )
      await shoot("-expired")

      await probeMark(target, "policy-expiry-recover")
      const recoverRevision = fixture.setPolicy(documentPolicy(false, 300))
      await reloadPolicy(target, fixture, recoverRevision)
      const recoverInvalidation = await awaitInvalidation(target)
      const recoverMark = recoverInvalidation.marks.at(-1)?.at ?? 0
      const recoveredDecision = await waitForDollarDecision(target, {
        since: recoverMark,
        source: "cloud",
        sessionID: historySessions.org,
        status: "visible",
        timeout: 20_000,
      })
      await waitForHeader(target, (text) => /\$42\.50/.test(text), 25_000, "recovered organization amount")
      observed.push(`expiry recovery: decision=${recoveredDecision.loaded.status} restored $42.50`)

      const corePids = await findCorePids(home)
      if (!corePids.length) throw new Error("Could not identify the scenario Core process for reconnect")
      let signalled = 0
      for (const pid of corePids) {
        try {
          process.kill(pid, "SIGTERM")
          signalled += 1
        } catch (error) {
          if (error instanceof Error && "code" in error && error.code === "ESRCH") continue
          throw error
        }
      }
      observed.push(`reconnect kill: signalled=${signalled} scenario Core PID(s)=${corePids.join(",")}`)
      await target.body.locator(".startup-error-banner").first().waitFor({ state: "visible", timeout: 25_000 })
      await waitForHeader(target, (text) => !/\$\s?\d/.test(text), 15_000, "disconnect hides amount")
      await waitForTokens(target, [/Tokens/, /2\.0M/, /1\.5M/], 10_000, "disconnect keeps tokens")
      await shoot("-disconnected")
      await target.body.locator(".startup-error-retry").first().click({ timeout: 5_000 })
      await waitForConnectedPrompt(target.prompt)
      await waitForHeader(target, (text) => /\$42\.50/.test(text), 30_000, "reconnected organization amount")
      await waitForTokens(target, [/Tokens/, /2\.0M/, /1\.5M/], 10_000, "reconnected tokens")
      observed.push("reconnect: amount hidden while disconnected, $42.50 restored after retry, tokens visible")
      await shoot("-reconnected")
    } else if (scenario.id === "HIST-03-org-history-agent-manager-restore") {
      const target = current.target
      await waitForModel(target.body)
      fixture.setScript([
        {
          kind: "text",
          text: "Restored local control complete.",
          usage: { input: 2_000_000, output: 1_500_000 },
        },
      ])
      await installHistoryProbe(target)
      await sendPrompt(target.prompt, target.body, "E2E HIST-03 local restore control")
      await waitForText(target.body, /Restored local control complete\./)
      await waitForIdle(target.body)
      await waitForHeader(target, (text) => /\$5,000\.00/.test(text), 20_000, "local control amount")
      await waitForTokens(target, [/Tokens/, /2\.0M/, /1\.5M/], 10_000, "local control tokens")
      const usageDetail = await openUsageDetail(target)
      const detailText = await waitForValue(
        async () =>
          await bounded(
            usageDetail.innerText().catch(() => ""),
            800,
            "",
          ),
        (text) => /\$5,000\.00/.test(text) && /In 2,000,000/.test(text) && /Out 1,500,000/.test(text),
        10_000,
        "expanded local usage summary cost and tokens",
      )
      observed.push(
        `sidebar usage summary expanded with model cost and token detail: ${detailText.replace(/\s+/g, " ").slice(0, 180)}`,
      )
      await shoot("-local-permitted")

      await probeMark(target, "restore-policy-restricted")
      const restrictedRevision = fixture.setPolicy(documentPolicy(true, 300))
      await reloadPolicy(target, fixture, restrictedRevision)
      const restrictedInvalidation = await awaitInvalidation(target)
      const restrictedMark = restrictedInvalidation.marks.at(-1)?.at ?? 0
      const restrictedDecision = await waitForDollarDecision(target, {
        since: restrictedMark,
        source: "local",
        status: "restricted",
        timeout: 20_000,
      })
      await waitForHeader(target, (text) => !/\$\s?\d/.test(text), 25_000, "restricted local amount hidden")
      await waitForTokens(target, [/Tokens/, /2\.0M/, /1\.5M/], 10_000, "restricted local tokens")
      const restrictedDetail = await openUsageDetail(target)
      const restrictedDetailText = await waitForValue(
        async () =>
          await bounded(
            restrictedDetail.innerText().catch(() => ""),
            800,
            "",
          ),
        (text) => /In 2,000,000/.test(text) && /Out 1,500,000/.test(text) && !/\$\s?\d/.test(text),
        10_000,
        "restricted usage detail keeps tokens and hides model cost",
      )
      const restrictedProbe = await readHistoryProbe(target)
      const restrictedGuard = staleFlash(restrictedProbe, restrictedMark, "local restricted policy", true)
      observed.push(
        `restricted local policy: decision=${restrictedDecision.loaded.status}, amount hidden, tokens visible, usage detail hides model cost (${restrictedDetailText.replace(/\s+/g, " ").slice(0, 140)}), invalidated=${restrictedGuard.invalidated}, staleFlash=false`,
      )
      await shoot("-local-restricted")

      current = await reboot()
      const restoredTarget = current.target
      await waitForConnectedPrompt(restoredTarget.prompt)
      await installHistoryProbe(restoredTarget)
      await probeMark(restoredTarget, "restore-open-local")
      await openHistoryPanel(current.page, restoredTarget)
      await restoredTarget.body.locator("#history-tab-local").click()
      const localRow = restoredTarget.body.locator('[data-slot="list-item"]').first()
      await localRow.waitFor({ state: "visible", timeout: 20_000 })
      const localRowText = await localRow.innerText()
      await localRow.click()
      await waitForText(restoredTarget.body, /Restored local control complete\./, 20_000)
      const restoredProbeState = await readHistoryProbe(restoredTarget)
      const restoredMark = restoredProbeState.marks.at(-1)?.at ?? 0
      const restoredDecision = await waitForDollarDecision(restoredTarget, {
        since: restoredMark,
        source: "local",
        status: "restricted",
        requireInvalidation: false,
        timeout: 15_000,
      })
      await Bun.sleep(300)
      if (/\$\s?\d/.test(await headerCost(restoredTarget))) {
        throw new Error("Restored restricted session rendered a dollar amount after its hidden decision")
      }
      await waitForHeader(restoredTarget, (text) => !/\$\s?\d/.test(text), 15_000, "restored restricted amount hidden")
      await waitForTokens(restoredTarget, [/Tokens/, /2\.0M/, /1\.5M/], 10_000, "restored restricted tokens")
      observed.push(
        `restored local session "${localRowText.replace(/\s+/g, " ").trim()}" received decision=${restoredDecision.loaded.status}, kept amount hidden under restricted policy and tokens visible`,
      )
      await shoot("-restored-restricted")

      await probeMark(restoredTarget, "restore-policy-neutral")
      const neutralRevision = fixture.setPolicy(documentPolicy(false, 300))
      await reloadPolicy(restoredTarget, fixture, neutralRevision)
      const neutralInvalidation = await awaitInvalidation(restoredTarget)
      const neutralMark = neutralInvalidation.marks.at(-1)?.at ?? 0
      const neutralDecision = await waitForDollarDecision(restoredTarget, {
        since: neutralMark,
        source: "local",
        status: "visible",
        timeout: 20_000,
      })
      await waitForHeader(restoredTarget, (text) => /\$5,000\.00/.test(text), 25_000, "restored neutral local amount")
      await waitForTokens(restoredTarget, [/Tokens/, /2\.0M/, /1\.5M/], 10_000, "restored neutral tokens")
      const restoredUsage = await openUsageDetail(restoredTarget)
      await waitForValue(
        async () =>
          await bounded(
            restoredUsage.innerText().catch(() => ""),
            800,
            "",
          ),
        (text) => /\$5,000\.00/.test(text) && /In 2,000,000/.test(text),
        10_000,
        "restored usage summary cost restored",
      )
      observed.push(
        `restored neutral policy: decision=${neutralDecision.loaded.status}, identical local $5,000.00 restored with usage cost detail (accounting unchanged)`,
      )
      await shoot("-restored-permitted")

      await paletteCommand(current.page, "Kilo Code: Agent Manager")
      const manager = await findAgentManagerFrame(browser!, 20_000)
      await waitForText(manager.body, /Agent Manager|Show History|Kilo/i, 15_000)
      const historyButton = manager.body.locator(".show-history-btn").first()
      if (await historyButton.isVisible().catch(() => false)) await historyButton.click()
      else {
        const projectHistory = manager.body.locator('[aria-label="Show History"], [aria-label="Show history"]').first()
        if (await projectHistory.isVisible().catch(() => false)) await projectHistory.click()
        else {
          await manager.body.evaluate((element) => {
            const host = window as unknown as { postMessage?: (message: unknown) => void }
            host.postMessage?.({ type: "navigate", view: "history" })
          })
        }
      }
      await manager.body.locator("#history-tab-cloud").waitFor({ state: "visible", timeout: 15_000 })
      await manager.body.locator("#history-tab-cloud").click()
      await waitCloudList(manager, fixture, organizationID)
      const managerOrg = manager.body.locator(`[data-slot="list-item"][data-key="${historySessions.org}"]`).first()
      await managerOrg.waitFor({ state: "visible", timeout: 20_000 })
      const managerRow = await managerOrg.innerText()
      await managerOrg.click()
      await waitForText(manager.body, new RegExp(historyText.org.replace(".", "\\.")), 20_000)
      await waitForHeader(manager, (text) => /\$42\.50/.test(text), 20_000, "Agent Manager permitted amount")
      await waitForTokens(manager, [/Tokens/, /2\.0M/, /1\.5M/], 10_000, "Agent Manager tokens")
      observed.push(`Agent Manager cloud history "${managerRow.replace(/\s+/g, " ").trim()}" shows $42.50 and tokens`)
      await shoot("-agent-manager-permitted")

      await installHistoryProbe(manager)
      await probeMark(manager, "agent-manager-restricted")
      const managerRestricted = fixture.setPolicy(documentPolicy(true, 300))
      await reloadPolicy(restoredTarget, fixture, managerRestricted)
      await waitForHeader(manager, (text) => !/\$\s?\d/.test(text), 25_000, "Agent Manager restricted amount hidden")
      await waitForTokens(manager, [/Tokens/, /2\.0M/, /1\.5M/], 10_000, "Agent Manager restricted tokens")
      const managerInvalidation = await awaitInvalidation(manager)
      const managerMark = managerInvalidation.marks.at(-1)?.at ?? 0
      const managerDecision = await waitForDollarDecision(manager, {
        since: managerMark,
        source: "cloud",
        sessionID: historySessions.org,
        status: "restricted",
        timeout: 20_000,
      })
      const managerGuard = staleFlash(
        await readHistoryProbe(manager),
        managerMark,
        "Agent Manager restricted policy",
        true,
      )
      if (/\$\s?\d/.test(await headerCost(manager)))
        throw new Error("Agent Manager restricted policy rendered a dollar amount")
      observed.push(
        `Agent Manager restricted policy: decision=${managerDecision.loaded.status}, amount hidden while tokens remain, invalidated=${managerGuard.invalidated}, staleFlash=false`,
      )
      await shoot("-agent-manager-restricted")
    } else {
      throw new Error(`Unknown cloud history scenario: ${scenario.id}`)
    }
    return {
      id: scenario.id,
      title: scenario.title,
      group: scenario.group,
      result: "passed",
      attribution: scenario.attribution,
      expected: scenario.expected,
      screenshots: shots,
      observed: observed.join("\n"),
    }
  } catch (error) {
    await captureFailure()
    const stopped = aborted(runtime)
    if (error instanceof SetupError && !stopped) {
      if (shots.length) runtime.screenshots?.push(...shots)
      throw error
    }
    return {
      id: scenario.id,
      title: scenario.title,
      group: scenario.group,
      result: stopped ? "not_run" : error instanceof Blocking ? "blocked" : "failed",
      attribution: scenario.attribution,
      expected: scenario.expected,
      screenshots: shots,
      observed: observed.join("\n"),
      error: stopped
        ? "Interrupted before completion"
        : error instanceof Error
          ? (error.stack ?? error.message)
          : String(error),
    }
  } finally {
    detach?.()
    runtime.logs?.push(join(runtime.reportDir, `${scenario.id}.log`))
    await cleanup({
      cli: runtime.cli,
      failures: runtime.cleanupFailures,
      editor,
      browser,
      stdout: stdoutPromise,
      stderr: stderrPromise,
      log,
      copyLogsFrom: userData ? join(userData, "logs") : undefined,
      copyLogsTo: join(runtime.artifactDir, `${scenario.id}-vscode-logs`),
      fixture: fixtureRef,
      workspace: workspace || undefined,
      root,
      loggedIn,
    })
  }
}

async function findAgentManagerFrame(browser: Browser, timeout = 20_000): Promise<ChatTarget> {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    for (const frame of frames(browser)) {
      const prompt = frame.locator("textarea.prompt-input")
      const nested = frame.locator("iframe").first().contentFrame()
      const nestedPrompt = nested.locator("textarea.prompt-input")
      for (const candidate of [
        { prompt, body: frame.locator("body") },
        { prompt: nestedPrompt, body: nested.locator("body") },
      ]) {
        const count = await bounded(
          candidate.prompt.count().catch(() => 0),
          500,
          0,
        )
        if (!count) continue
        const text = await bounded(
          candidate.body.innerText().catch(() => ""),
          800,
          "",
        )
        if (/Agent Manager|Worktrees|Show History|Get started/i.test(text)) {
          return { frame, prompt: candidate.prompt, body: candidate.body }
        }
      }
    }
    await Bun.sleep(200)
  }
  throw new Error("Agent Manager webview did not render")
}

async function runSelected(selection: Selection, runtime: Runtime): Promise<CaseResult[]> {
  const results = runtime.results ?? []
  runtime.results = results
  for (const scenario of selection.ui) {
    if (aborted(runtime)) {
      results.push(notRun(scenario.id, scenario.title, "CFG"))
      continue
    }
    results.push(await runUiScenario(scenario, runtime))
  }
  for (const scenario of selection.history) {
    if (aborted(runtime)) {
      results.push(notRun(scenario.id, scenario.title, scenario.group))
      continue
    }
    results.push(await runCloudHistoryScenario(scenario, runtime))
  }
  const sessions: ChatSession[] = ["default", "apply-patch", "local-permissions", "code-mode", "custom-tools"]
  for (const session of sessions) {
    const rows = selection.chat.filter((scenario) => (scenario.session ?? "default") === session)
    if (!rows.length) continue
    if (aborted(runtime)) {
      for (const scenario of rows) results.push(notRun(scenario.id, scenario.title, scenario.group))
      continue
    }
    const ids = new Set(rows.map((scenario) => scenario.id))
    try {
      await runChatScenarios((context) => buildChatScenarios(context), ids, runtime, session)
    } catch (error) {
      if (aborted(runtime)) {
        for (const scenario of rows) {
          if (!results.some((row) => row.id === scenario.id)) {
            results.push(notRun(scenario.id, scenario.title, scenario.group))
          }
        }
        continue
      }
      const detail = error instanceof Error ? error.message : String(error)
      throw error instanceof SetupError ? error : new SetupError(`Chat session "${session}" failed: ${detail}`)
    }
  }
  await runReloadScenarios(selection.reload, runtime)
  return results
}
