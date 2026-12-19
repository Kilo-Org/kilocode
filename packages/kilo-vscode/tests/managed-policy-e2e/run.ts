import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { downloadAndUnzipVSCode, resolveCliArgsFromVSCodeExecutablePath } from "@vscode/test-electron"
import { chromium, type Browser, type Locator, type Page } from "playwright-core"
import { verify } from "../../script/verify-vsix"
import { organizationID, sideEffect, startManagedPolicyFixture, type PolicyScenario } from "./fixture"

const packageRoot = resolve(import.meta.dir, "../..")
const repositoryRoot = resolve(packageRoot, "../..")
const outputRoot = resolve(process.env.KILO_MANAGED_POLICY_E2E_OUTPUT ?? join(tmpdir(), "kilo-managed-policy-e2e"))
const vsix = join(outputRoot, "kilo-code-managed-policy.vsix")
const binary = join(packageRoot, "bin", process.platform === "win32" ? "kilo.exe" : "kilo")
const entry = `extension/bin/${process.platform === "win32" ? "kilo.exe" : "kilo"}`

type CommandResult = { exit: number; stdout: string; stderr: string }
type ScenarioResult = {
  scenario: PolicyScenario
  result: "passed" | "failed"
  expected: string
  screenshot: string
  modelRequests: number
  sideEffectCreated: boolean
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
  const details = await Promise.all(
    frames(browser).map(async (frame) => ({
      url: frame.url(),
      text: (
        await bounded(
          frame
            .locator("body")
            .innerText()
            .catch(() => ""),
          500,
          "",
        )
      ).slice(0, 500),
      html: (
        await bounded(
          frame
            .locator("body")
            .innerHTML()
            .catch(() => ""),
          500,
          "",
        )
      ).slice(0, 500),
    })),
  )
  throw new Error(`Kilo chat webview did not expose its prompt input: ${JSON.stringify(details)}`)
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

async function visibleText(body: Locator, expected: RegExp) {
  const deadline = Date.now() + 60_000
  let latest = ""
  while (Date.now() < deadline) {
    latest = await bounded(
      body.innerText().catch(() => ""),
      1_000,
      "",
    )
    if (expected.test(latest)) return latest
    await Bun.sleep(250)
  }
  throw new Error(`Timed out waiting for ${expected}; latest webview text:\n${latest}`)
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

async function sendPrompt(body: Locator) {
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

async function stop(process: Bun.Subprocess, browser: Browser | undefined) {
  if (process.exitCode === null) {
    process.kill("SIGTERM")
    await Promise.race([process.exited, Bun.sleep(5_000)])
    if (process.exitCode === null) process.kill("SIGKILL")
  }
  if (browser) await Promise.race([browser.close().catch(() => undefined), Bun.sleep(2_000)])
}

const expected: Record<PolicyScenario, RegExp> = {
  deny: /blocked by your organization's fallback policy/i,
  ask: /Your organization requires a one-time approval for this action\./i,
  "update-required": /Update Kilo to use this organization's permission policy\./i,
  unavailable: /organization permission policy is unavailable/i,
}

function assertScenarioResult(input: {
  scenario: PolicyScenario
  text: string
  marker: string
  modelRequests: number
}) {
  if (
    input.scenario === "ask" &&
    (!/Allow once/i.test(input.text) || input.text.includes("Manage Auto-Approve Rules"))
  ) {
    throw new Error("Managed approval did not expose only the one-time action")
  }
  if (existsSync(input.marker)) throw new Error(`Managed policy probe created denied side effect ${input.marker}`)
  if ((input.scenario === "update-required" || input.scenario === "unavailable") && input.modelRequests !== 0) {
    throw new Error(`${input.scenario} contacted the model before policy admission`)
  }
}

async function runScenario(input: {
  scenario: PolicyScenario
  executable: string
  extensions: string
}): Promise<ScenarioResult> {
  const root = mkdtempSync(join(tmpdir(), `kmp-${input.scenario.slice(0, 3)}-`))
  const home = join(root, "h")
  const workspace = join(root, "w")
  const userData = join(root, "u")
  for (const path of [home, workspace, userData, join(userData, "User")]) mkdirSync(path, { recursive: true })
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

  const fixture = startManagedPolicyFixture({ scenario: input.scenario, home, workspace })
  const debug = await port()
  const screenshot = join(outputRoot, `${input.scenario}.png`)
  const log = join(outputRoot, `${input.scenario}.log`)
  let browser: Browser | undefined
  let page: Page | undefined
  let editor: Bun.Subprocess | undefined
  let stdoutPromise: Promise<string> | undefined
  let stderrPromise: Promise<string> | undefined
  try {
    console.log(`[managed-policy-e2e] ${input.scenario}: enroll account`)
    await command(binary, ["account", "login", "--device"], { cwd: workspace, env: fixture.env })
    await command(binary, ["account", "select-organization", organizationID, "--device"], {
      cwd: workspace,
      env: fixture.env,
    })
    await fixture.activate()

    console.log(`[managed-policy-e2e] ${input.scenario}: launch VS Code`)
    editor = Bun.spawn(
      [
        input.executable,
        workspace,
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
        `--user-data-dir=${userData}`,
        `--extensions-dir=${input.extensions}`,
        `--remote-debugging-port=${debug}`,
      ],
      {
        cwd: workspace,
        env: { ...process.env, ...fixture.env },
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    stdoutPromise = new Response(editor.stdout).text()
    stderrPromise = new Response(editor.stderr).text()
    browser = await connect(debug)
    console.log(`[managed-policy-e2e] ${input.scenario}: open Kilo`)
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
    console.log(`[managed-policy-e2e] ${input.scenario}: run policy probe`)
    await chatTarget.prompt.fill("")
    await chatTarget.prompt.pressSequentially("Run the managed organization policy probe.")
    await chatTarget.prompt.press("Enter")
    await Bun.sleep(500)
    const pending = await bounded(
      chatTarget.prompt.inputValue().catch(() => ""),
      1_000,
      "",
    )
    if (pending) await sendPrompt(chatTarget.body)
    const text = await visibleText(chatTarget.body, expected[input.scenario])
    console.log(`[managed-policy-e2e] ${input.scenario}: capture evidence`)
    await page.screenshot({ path: screenshot, animations: "disabled" })

    const marker = join(workspace, sideEffect)
    const sideEffectCreated = existsSync(marker)
    assertScenarioResult({ scenario: input.scenario, text, marker, modelRequests: fixture.modelRequests() })

    return {
      scenario: input.scenario,
      result: "passed",
      expected: expected[input.scenario].source,
      screenshot,
      modelRequests: fixture.modelRequests(),
      sideEffectCreated,
    }
  } catch (error) {
    await page?.screenshot({ path: screenshot, animations: "disabled" }).catch(() => undefined)
    return {
      scenario: input.scenario,
      result: "failed",
      expected: expected[input.scenario].source,
      screenshot,
      modelRequests: fixture.modelRequests(),
      sideEffectCreated: existsSync(join(workspace, sideEffect)),
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    }
  } finally {
    console.log(`[managed-policy-e2e] ${input.scenario}: stop VS Code`)
    if (editor) {
      await stop(editor, browser)
    }
    const [stdout, stderr] = await Promise.all([
      Promise.race([stdoutPromise ?? "", Bun.sleep(2_000).then(() => "")]),
      Promise.race([stderrPromise ?? "", Bun.sleep(2_000).then(() => "")]),
    ])
    writeFileSync(log, `${stdout}\n${stderr}`)
    const logs = join(userData, "logs")
    if (existsSync(logs))
      cpSync(logs, join(outputRoot, `${input.scenario}-vscode-logs`), { recursive: true, force: true })
    await command(binary, ["account", "logout"], { cwd: workspace, env: fixture.env, allowFailure: true })
    fixture.stop()
    rmSync(root, { recursive: true, force: true })
  }
}

mkdirSync(outputRoot, { recursive: true })
console.log("[managed-policy-e2e] build bundled Core and extension")
await command("bun", ["script/local-bin.ts", "--force", "--compiled"], { cwd: packageRoot })
await command("bun", ["run", "package"], { cwd: packageRoot })
await command("bunx", ["vsce", "package", "--no-dependencies", "--skip-license", "-o", vsix], {
  cwd: packageRoot,
  env: { npm_config_ignore_scripts: "true" },
})
const binaryDigest = await verify({ file: vsix, binary, entry })
const vsixDigest = createHash("sha256").update(readFileSync(vsix)).digest("hex")

const downloaded = await downloadAndUnzipVSCode("stable")
const executable = existsSync(downloaded) ? downloaded : join(dirname(downloaded), "Code")
if (!existsSync(executable)) throw new Error(`Downloaded VS Code executable does not exist: ${downloaded}`)
const cli = resolveCliArgsFromVSCodeExecutablePath(executable)
const extensions = join(outputRoot, "extensions")
const installData = join(outputRoot, "install-data")
mkdirSync(extensions, { recursive: true })
mkdirSync(installData, { recursive: true })
await command(cli[0] ?? executable, [
  ...cli.slice(1),
  "--install-extension",
  vsix,
  "--force",
  `--extensions-dir=${extensions}`,
  `--user-data-dir=${installData}`,
])
console.log("[managed-policy-e2e] installed packaged extension")
const version = await command(cli[0] ?? executable, [...cli.slice(1), "--version"])
const revision = await command("git", ["rev-parse", "HEAD"], { cwd: repositoryRoot })
const installed = readdirSync(extensions).find((name) => name.startsWith("kilocode.kilo-code-"))
if (!installed) throw new Error(`Installed Kilo extension not found in ${extensions}`)

const allScenarios: PolicyScenario[] = ["deny", "ask", "update-required", "unavailable"]
const requested = process.env.KILO_MANAGED_POLICY_E2E_SCENARIOS?.split(",") ?? allScenarios
const scenarios = allScenarios.filter((scenario) => requested.includes(scenario))
if (!scenarios.length) throw new Error(`No managed policy scenarios matched: ${requested.join(",")}`)
const results: ScenarioResult[] = []
for (const scenario of scenarios) {
  results.push(await runScenario({ scenario, executable, extensions }))
}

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
    results,
  }),
)

const failures = results.filter((result) => result.result === "failed")
if (failures.length) throw new Error(`${failures.length} managed policy packaged scenario(s) failed; see ${reportPath}`)
