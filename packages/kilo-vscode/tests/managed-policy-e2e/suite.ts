import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chromium, type Browser, type Frame, type Locator, type Page } from "playwright-core"
import {
  clearPolicyCache,
  organizationID,
  prepareWorkspace,
  sideEffect,
  startManagedPolicyFixture,
  type ManagedPolicyFixture,
} from "@kilocode/kilo-e2e/managed-policy/fixture"
import {
  buildChatScenarios,
  reload,
  type ChatScenario,
  type ChatSession,
  type UiScenario,
} from "@kilocode/kilo-e2e/managed-policy/scenarios"
import { allocatePort, cdpConfig, cdpTimeoutFailure, launchFailure } from "./diagnostics"
import { SetupError } from "./errors"
import { cdpUrl, launchArgs } from "./launch"
import type { CaseResult } from "./report"
import type { Selection } from "./selection"
import {
  SESSION_EVENTS_FILE,
  createSessionRecorder,
  type SessionEventInput,
  type SessionInteraction,
  type SessionRecorder,
} from "./session"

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
        return { prompt: direct, body: frame.locator("body") }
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

async function openKiloWithMouse(page: Page) {
  const deadline = Date.now() + 30_000
  let last: unknown
  while (Date.now() < deadline) {
    if (stopped()) throw new Error("Interrupted")
    const target = page
      .locator('.activitybar [aria-label^="Kilo Code"], [id="workbench.view.extension.kilo-code-ActivityBar"]')
      .first()
    try {
      if (await target.count()) {
        await target.click({ timeout: 2_000 })
        return
      }
    } catch (error) {
      last = error
    }
    await Bun.sleep(200)
  }
  const labels = await page
    .locator(".activitybar [aria-label]")
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("aria-label")).filter((label): label is string => Boolean(label)),
    )
    .catch(() => [])
  throw new Error(
    `Could not click the Kilo Code activity bar item with real input${last instanceof Error ? `: ${last.message}` : ""}; labels: ${labels.join(", ")}`,
  )
}

async function completeOnboardingWithMouse(body: Locator): Promise<boolean> {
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
  if (!initial.includes("Welcome to Kilo")) return false
  const choice = body.locator("button.work-style-mode").filter({ hasText: "High autonomy" }).first()
  const rendered = await bounded(
    choice
      .waitFor({ state: "visible", timeout: 5_000 })
      .then(() => true)
      .catch(() => false),
    6_000,
    false,
  )
  if (!rendered) throw new Error("Kilo high-autonomy onboarding option was not rendered")
  await choice.click({ timeout: 5_000 })
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    const text = await bounded(
      body.innerText().catch(() => ""),
      500,
      "",
    )
    if (!text.includes("Welcome to Kilo")) return true
    await Bun.sleep(100)
  }
  throw new Error("Kilo onboarding did not close after selecting high autonomy")
}

async function recordStep<T>(
  recorder: SessionRecorder,
  step: string,
  action: SessionEventInput["action"],
  run: () => Promise<T>,
  detail?: (value: T) => string,
): Promise<T> {
  try {
    const value = await run()
    const line = detail?.(value)
    recorder.emit({ kind: "step", step, action, status: "passed", ...(line ? { detail: line } : {}) })
    return value
  } catch (error) {
    recorder.emit({
      kind: "step",
      step,
      action,
      status: "failed",
      detail: error instanceof Error ? error.message : String(error),
    })
    throw error
  }
}

async function sendPromptWithInput(recorder: SessionRecorder, prompt: Locator, body: Locator, text: string) {
  await waitForConnectedPrompt(prompt)
  await recordStep(recorder, "click-prompt", "click", async () => {
    await prompt.click({ timeout: 5_000 })
  })
  await recordStep(
    recorder,
    "keyboard-prompt",
    "keyboard",
    async () => {
      const current = await prompt.inputValue().catch(() => "")
      if (current) {
        await prompt.press("Control+A")
        await prompt.press("Backspace")
      }
      await prompt.pressSequentially(text)
      const typed = await bounded(
        prompt.inputValue().catch(() => ""),
        1_000,
        "",
      )
      if (typed !== text) {
        throw new Error(
          `Prompt input mismatch after keyboard entry: expected ${JSON.stringify(text)} but observed ${JSON.stringify(typed)}`,
        )
      }
      await prompt.press("Enter")
      await Bun.sleep(400)
    },
    () => `typed ${text.length} characters and pressed Enter`,
  )
  const pending = await bounded(
    prompt.inputValue().catch(() => ""),
    1_000,
    "",
  )
  if (!pending) return
  await recordStep(
    recorder,
    "click-send",
    "click",
    async () => {
      const send = body.locator('.prompt-input-hint-pinned button[aria-label^="Send"]').first()
      await send.click({ timeout: 10_000 })
    },
    () => "send button",
  )
}

async function waitForUserMessage(body: Locator, text: string, timeout = 20_000) {
  const deadline = Date.now() + timeout
  let seen: string[] = []
  while (Date.now() < deadline) {
    seen = await bounded(
      body
        .locator('[data-component="user-message"] [data-slot="user-message-text"]')
        .allInnerTexts()
        .catch(() => []),
      1_000,
      [],
    )
    if (seen.some((value) => value.trim() === text.trim())) return
    await Bun.sleep(200)
  }
  throw new Error(
    `Rendered user message did not match the exact prompt; expected ${JSON.stringify(text)}; observed ${JSON.stringify(seen.slice(0, 10))}`,
  )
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

export async function runSessionInteraction(session: SessionInteraction, runtime: Runtime): Promise<CaseResult> {
  activeSignal = runtime.signal
  const id = session.id
  const eventsFile = join(runtime.artifactDir, SESSION_EVENTS_FILE)
  rmSync(eventsFile, { force: true })
  const recorder = createSessionRecorder(session, eventsFile)
  runtime.logs?.push(join(runtime.reportDir, SESSION_EVENTS_FILE))
  recorder.emit({ kind: "session.start", step: "session.start", action: "session", status: "started" })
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
  let result: CaseResult | undefined
  const shots: string[] = []
  const shot = async (name: string) => {
    if (!capture) return undefined
    const file = join(runtime.artifactDir, `${name}.png`)
    const shown = join(runtime.reportDir, `${name}.png`)
    rmSync(file, { force: true })
    try {
      await capture.screenshot({ path: file, animations: "disabled" })
    } catch {
      return undefined
    }
    return existsSync(file) ? shown : undefined
  }
  try {
    root = realpathSync(mkdtempSync(join(tmpdir(), "kmp-session-")))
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
    const fixture = startManagedPolicyFixture({ home, workspace })
    fixtureRef = fixture
    fixture.setPolicy({ kind: "document" })
    fixture.setScript([{ kind: "text", text: session.expected }])
    const debug = await port()
    console.log(`[policy-e2e] session ${id}: enroll`)
    await enroll(runtime.cli, fixture, workspace, runtime.signal)
    if (stopped()) throw new Error("Interrupted")
    loggedIn = true
    clearPolicyCache(home)
    const launched = launch(runtime, { workspace, userData, debug, env: { ...fixture.env } })
    editor = launched.editor
    stdoutPromise = launched.stdout
    stderrPromise = launched.stderr
    detach = bindAbort(runtime, editor, () => browser)
    const activeBrowser = await connect(debug, {
      launched,
      log: join(runtime.artifactDir, `${id}.log`),
      signal: runtime.signal,
    })
    browser = activeBrowser
    const page = await workbench(activeBrowser)
    capture = page
    recorder.emit({ kind: "step", step: "launch-workbench", action: "launch", status: "passed" })
    let chatTarget: Awaited<ReturnType<typeof chat>> | undefined
    let chatError: unknown
    for (let attempt = 0; attempt < 3 && !chatTarget; attempt += 1) {
      try {
        await recordStep(
          recorder,
          "click-kilo-activity",
          "click",
          async () => {
            await openKiloWithMouse(page)
            chatTarget = await chat(activeBrowser)
          },
          () => "activity bar",
        )
      } catch (error) {
        chatError = error
        if (attempt === 2) break
        await Bun.sleep(500)
      }
    }
    if (!chatTarget) throw chatError ?? new Error("Kilo chat webview did not open")
    if (await completeOnboardingWithMouse(chatTarget.body)) {
      recorder.emit({
        kind: "step",
        step: "click-onboarding",
        action: "click",
        status: "passed",
        detail: "High autonomy",
      })
    }
    await waitForConnectedPrompt(chatTarget.prompt)
    await waitForModel(chatTarget.body)
    await Bun.sleep(500)
    await sendPromptWithInput(recorder, chatTarget.prompt, chatTarget.body, session.prompt)
    await recordStep(
      recorder,
      "rendered-user-message",
      "assert",
      () => waitForUserMessage(chatTarget!.body, session.prompt),
      () => "exact prompt visible",
    )
    const match = new RegExp(session.expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    const after = await recordStep(
      recorder,
      "visible-result",
      "assert",
      () => waitForText(chatTarget!.body, match, 40_000, session.prompt),
      () => `visible: ${session.expected}`,
    )
    await waitForIdle(chatTarget.body).catch(() => undefined)
    const shown = await recordStep(
      recorder,
      "screenshot",
      "screenshot",
      async () => {
        const value = await shot(id)
        if (!value) throw new Error(`Could not capture ${id}.png`)
        return value
      },
      () => `${id}.png`,
    )
    shots.push(shown)
    recorder.emit({ kind: "session.end", step: "session.end", action: "session", status: "passed" })
    result = {
      id,
      title: session.title,
      group: "SESSION",
      result: "passed",
      attribution: "n/a (registered session interaction)",
      expected: session.expected,
      screenshots: shots,
      observed: after.slice(-1200),
    }
  } catch (error) {
    const stopped = aborted(runtime)
    const detail = error instanceof Error ? (error.message ?? String(error)) : String(error)
    if (!stopped) {
      const failedShot = await shot(`${id}-failed`).catch(() => undefined)
      if (failedShot) shots.push(failedShot)
    }
    recorder.emit({
      kind: "session.end",
      step: "session.end",
      action: "session",
      status: "failed",
      detail: stopped ? "Interrupted before completion" : detail,
    })
    if (error instanceof SetupError && !stopped) {
      if (shots.length) runtime.screenshots?.push(...shots)
      throw error
    }
    result = {
      id,
      title: session.title,
      group: "SESSION",
      result: stopped ? "not_run" : "failed",
      attribution: "n/a (registered session interaction)",
      expected: session.expected,
      screenshots: shots,
      observed: stopped ? "Interrupted before completion" : undefined,
      error: stopped ? "Interrupted before completion" : detail,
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
    activeSignal = undefined
  }
  if (!result) throw new Error("Session interaction produced no result")
  results.push(result)
  runtime.results = results
  return result
}

export async function runSelection(selection: Selection, runtime: Runtime): Promise<CaseResult[]> {
  activeSignal = runtime.signal
  try {
    return await runSelected(selection, runtime)
  } finally {
    activeSignal = undefined
  }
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
