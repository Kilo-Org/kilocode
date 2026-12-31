import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chromium, type Browser, type Frame, type Locator, type Page } from "playwright-core"
import type { ManagedPolicyFixture } from "@kilocode/kilo-e2e/managed-policy/fixture"
import { allocatePort, cdpConfig, cdpTimeoutFailure, launchFailure } from "./diagnostics"
import { SetupError } from "./errors"
import { cdpUrl, launchArgs } from "./launch"
import type { CaseResult } from "./report"

export type Runtime = {
  artifactDir: string
  reportDir: string
  executable: string
  cli: string
  extensions: string
  headless?: boolean
  signal?: AbortSignal
  logs?: string[]
  screenshots?: string[]
  cleanupFailures?: string[]
  results?: CaseResult[]
}

let activeSignal: AbortSignal | undefined

export function setActiveSignal(signal: AbortSignal) {
  activeSignal = signal
}

export function aborted(runtime: Runtime) {
  return runtime.signal?.aborted === true
}

export function stopped() {
  return activeSignal?.aborted === true
}

export function notRun(id: string, title: string, group: string, attribution = "n/a (interrupted)"): CaseResult {
  return {
    id,
    title,
    group,
    result: "not_run",
    attribution,
    expected: "",
    screenshots: [],
    observed: "Interrupted before completion",
  }
}

export function bindAbort(runtime: Runtime, editor: Bun.Subprocess, browser: () => Browser | undefined): () => void {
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

const STREAM_LIMIT = 64 * 1024

function collectStream(stream: ReadableStream<Uint8Array> | undefined, limit = STREAM_LIMIT) {
  if (!stream) return { done: Promise.resolve(""), text: () => "", cancel: () => undefined }
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let text = ""
  let truncated = false
  let finished = false
  const append = (chunk: string) => {
    if (!chunk) return
    text += chunk
    if (text.length <= limit) return
    truncated = true
    text = text.slice(-limit)
  }
  const snapshot = () => (truncated ? `...[truncated]\n${text}` : text)
  const done = (async () => {
    try {
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        if (chunk.value) append(decoder.decode(chunk.value, { stream: true }))
      }
      append(decoder.decode())
    } catch {
      void 0
    } finally {
      finished = true
      try {
        reader.releaseLock()
      } catch {
        void 0
      }
    }
    return snapshot()
  })()
  const cancel = () => {
    if (finished) return
    try {
      void reader.cancel().catch(() => undefined)
    } catch {
      void 0
    }
  }
  return { done, text: snapshot, cancel }
}

export async function bounded<T>(promise: Promise<T>, milliseconds: number, fallback: T) {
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

export async function connect(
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

export async function workbench(browser: Browser) {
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

export function frames(browser: Browser) {
  return browser.contexts().flatMap((context) => context.pages().flatMap((page) => page.frames()))
}

export async function chat(browser: Browser, timeout = 20_000, exclude: Frame[] = []) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    for (const frame of frames(browser)) {
      if (exclude.includes(frame)) continue
      if (!frame.url().includes("vscode-webview")) continue
      const direct = frame.locator(".container textarea.prompt-input")
      if (await bounded(direct.count().catch(() => 0), 500, 0)) {
        const visible = await bounded(direct.first().isVisible().catch(() => false), 500, false)
        if (!visible) continue
        const text = await bounded(frame.locator("body").innerText().catch(() => ""), 500, "")
        if (/Chat with Copilot/i.test(text)) continue
        return { frame, prompt: direct.first(), body: frame.locator("body") }
      }
      const nestedFrame = frame.locator("iframe").first().contentFrame()
      const nested = nestedFrame.locator(".container textarea.prompt-input")
      if (await bounded(nested.count().catch(() => 0), 500, 0)) {
        const visible = await bounded(nested.first().isVisible().catch(() => false), 500, false)
        if (!visible) continue
        const text = await bounded(nestedFrame.locator("body").innerText().catch(() => ""), 500, "")
        if (/Chat with Copilot/i.test(text)) continue
        return { frame: nestedFrame, prompt: nested.first(), body: nestedFrame.locator("body") }
      }
    }
    await Bun.sleep(200)
  }
  const details = await Promise.all(
    frames(browser)
      .filter((frame) => frame.url().includes("vscode-webview"))
      .map(async (frame) => ({ url: frame.url(), text: (await bodyText(frame.locator("body"))).slice(0, 180) })),
  )
  throw new Error(`Kilo chat webview did not expose a visible prompt input; frames=${JSON.stringify(details)}`)
}

async function kiloVisible(page: Page) {
  for (const frame of page.frames()) {
    if (!frame.url().includes("vscode-webview")) continue
    const prompt = frame.locator(".container textarea.prompt-input").first()
    if (!(await prompt.count().catch(() => 0))) continue
    if (!(await prompt.isVisible().catch(() => false))) continue
    const text = await frame.locator("body").innerText().catch(() => "")
    if (/Chat with Copilot/i.test(text)) continue
    return true
  }
  return false
}

export async function openKilo(page: Page) {
  const deadline = Date.now() + 30_000
  let clicked = false
  while (Date.now() < deadline) {
    if (await kiloVisible(page)) return
    const item = page.locator('.activitybar [aria-label^="Kilo Code"]').first()
    const fallback = page.locator('[id="workbench.view.extension.kilo-code-v2"]').first()
    if (await item.count().catch(() => 0)) {
      await item.click({ timeout: 5_000 }).catch(() => undefined)
      clicked = true
      await Bun.sleep(800)
      continue
    }
    if (await fallback.count().catch(() => 0)) {
      await fallback.click({ timeout: 5_000 }).catch(() => undefined)
      clicked = true
      await Bun.sleep(800)
      continue
    }
    await Bun.sleep(200)
  }
  if (clicked && (await kiloVisible(page))) return
  const labels = await page
    .locator(".activitybar [aria-label]")
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("aria-label")).filter((label): label is string => Boolean(label)),
    )
  throw new Error(`Could not find or open the Kilo Code activity bar item; labels: ${labels.join(", ")}`)
}

export async function completeOnboarding(body: Locator) {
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

export async function waitForConnectedPrompt(prompt: Locator) {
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

export async function waitForModel(body: Locator) {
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

export async function bodyText(body: Locator) {
  return await bounded(
    body.innerText().catch(() => ""),
    1_500,
    "",
  )
}

export async function waitForText(body: Locator, match: RegExp, timeout = 30_000, after?: string) {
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

export async function waitForIdle(body: Locator, timeout = 25_000) {
  const deadline = Date.now() + timeout
  let text = ""
  while (Date.now() < deadline) {
    text = await bodyText(body)
    const busy = await bounded(
      body
        .evaluate((element) => {
          if (element.querySelector('button[aria-label="Stop"]')) return true
          const working = element.querySelector<HTMLElement>(
            '.session-dock-state[data-active]:not([aria-hidden="true"]) .session-working',
          )
          if (!working) return false
          return (
            working.querySelector(".working-indicator") !== null ||
            /Writing response|Considering next steps|Thinking|Working|Retrying|Delegating|Planning|Gathering context|Searching|Running commands|Making edits|Esc\s+to stop/i.test(
              working.textContent ?? "",
            )
          )
        })
        .catch(() => true),
      800,
      true,
    )
    if (!busy) return
    await Bun.sleep(200)
  }
  throw new Error(`Kilo session did not become idle; latest text:\n${text.slice(-600)}`)
}

export async function sendPrompt(prompt: Locator, body: Locator, text: string) {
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

export async function clickButton(body: Locator, pattern: string) {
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

export async function stop(process: Bun.Subprocess, browser: Browser | undefined): Promise<boolean> {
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

export type SessionCleanup = {
  cli: string
  failures?: string[]
  editor?: Bun.Subprocess
  browser?: Browser
  stdout?: Promise<string>
  stderr?: Promise<string>
  cancelOutput?: () => void
  log: string
  copyLogsFrom?: string
  copyLogsTo?: string
  fixture?: ManagedPolicyFixture
  workspace?: string
  root?: string
  loggedIn?: boolean
}

export async function cleanup(input: SessionCleanup) {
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
    try {
      input.cancelOutput?.()
    } catch {
      void 0
    }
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

export function writeSettings(userData: string) {
  writeFileSync(
    join(userData, "User", "settings.json"),
    JSON.stringify({
      "workbench.startupEditor": "none",
      "workbench.activityBar.location": "default",
      "workbench.statusBar.visible": true,
      "workbench.tips.enabled": false,
      "workbench.secondarySideBar.defaultVisibility": "hidden",
      "window.commandCenter": false,
      "security.workspace.trust.enabled": false,
      "chat.disableAIFeatures": true,
      "telemetry.telemetryLevel": "off",
      "editor.accessibilitySupport": "off",
      "kilo-code.v2.experimental.browserAutomation": true,
    }),
  )
}

export function launch(
  runtime: Runtime,
  input: { workspace: string; userData: string; debug: number; env: Record<string, string> },
) {
  if (stopped()) throw new Error("Interrupted")
  const args = launchArgs({
    workspace: input.workspace,
    userData: input.userData,
    extensions: runtime.extensions,
    debug: input.debug,
    headless: runtime.headless ?? true,
  })
  const editor = Bun.spawn([runtime.executable, ...args], {
    cwd: input.workspace,
    env: { ...process.env, ...input.env },
    stdout: "pipe",
    stderr: "pipe",
  })
  const stdout = collectStream(editor.stdout)
  const stderr = collectStream(editor.stderr)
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
    cancelOutput: () => {
      stdout.cancel()
      stderr.cancel()
    },
    output: () => [stdout.text(), stderr.text()].filter(Boolean).join("\n"),
    status: () => ({ exited: exit.code !== null, code: exit.code }),
  }
}

export async function enroll(cli: string, fixture: ManagedPolicyFixture, workspace: string, signal?: AbortSignal) {
  const { organizationID } = await import("@kilocode/kilo-e2e/managed-policy/fixture")
  await command(cli, ["account", "login", "--device"], { cwd: workspace, env: fixture.env, signal })
  await command(cli, ["account", "select-organization", organizationID, "--device"], {
    cwd: workspace,
    env: fixture.env,
    signal,
  })
}

export async function openCommand(page: Page, label: string) {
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
        return (
          value === name ||
          value === `Kilo Code: ${name}` ||
          value.startsWith(`${name} (`) ||
          value.startsWith(`${name},`)
        )
      })
      if (!target) return { ok: false, labels }
      target.click()
      return { ok: true, labels }
    }, label)
    .catch((error) => ({ ok: false, labels: [String(error)] }))
  if (!result.ok) throw new Error(`Could not click ${label} pane action; labels: ${result.labels.join(", ")}`)
  await Bun.sleep(600)
}

export async function runPaletteCommand(page: Page, label: string) {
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

export async function findFrame(browser: Browser, match: RegExp, timeout = 20_000) {
  return await findFrameWhere(
    browser,
    async (frame) => match.test(await bodyText(frame.locator("body"))),
    `frame matching ${match}`,
    timeout,
  )
}

export async function findFrameWhere(
  browser: Browser,
  predicate: (frame: Frame) => Promise<boolean>,
  description: string,
  timeout = 20_000,
) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    for (const frame of frames(browser)) {
      if (!frame.url().includes("vscode-webview")) continue
      if (await predicate(frame)) return frame
    }
    await Bun.sleep(200)
  }
  const details = await Promise.all(
    frames(browser)
      .filter((frame) => frame.url().includes("vscode-webview"))
      .map(async (frame) => ({
        url: frame.url(),
        text: (await bodyText(frame.locator("body"))).slice(0, 160),
      })),
  )
  throw new Error(`No ${description}: ${JSON.stringify(details)}`)
}

export async function clickTab(frame: Frame, match: RegExp) {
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

export async function prepareRoot(prefix: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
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
  writeSettings(userData)
  return { root, home, workspace, userData }
}

export function screenshotter(runtime: Runtime, getPage: () => Page | undefined) {
  return async (name: string) => {
    const file = join(runtime.artifactDir, `${name}.png`)
    const shown = join(runtime.reportDir, `${name}.png`)
    try {
      rmSync(file, { force: true })
    } catch {
      void 0
    }
    const page = getPage()
    if (!page) return undefined
    try {
      await page.screenshot({ path: file, animations: "disabled" })
    } catch {
      return undefined
    }
    if (!existsSync(file)) return undefined
    runtime.screenshots?.push(shown)
    return shown
  }
}

export async function portForTest() {
  return await port()
}


export async function reloadServer(page: Page) {
  await runPaletteCommand(page, "Restart Server")
  await Bun.sleep(1500)
}
