import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { Browser, Frame, Page } from "playwright-core"
import {
  clearPolicyCache,
  prepareWorkspace,
  startManagedPolicyFixture,
  type ManagedPolicyFixture,
} from "@kilocode/kilo-e2e/managed-policy/fixture"
import { manifestRegExp, v2CaseSupport, type ManifestUiCase } from "@kilocode/kilo-e2e/managed-policy"
import {
  aborted,
  bindAbort,
  bodyText,
  bounded,
  chat,
  cleanup,
  clickButton,
  command,
  completeOnboarding,
  connect,
  enroll,
  findFrameWhere,
  launch,
  notRun,
  openCommand,
  openKilo,
  portForTest,
  prepareRoot,
  reloadServer,
  screenshotter,
  sendPrompt,
  waitForConnectedPrompt,
  waitForIdle,
  waitForModel,
  waitForText,
  workbench,
  type Runtime,
} from "./helpers"
import type { CaseResult } from "./report"

type ChatTarget = Awaited<ReturnType<typeof chat>>

function initialize(workspace: string, root: string) {
  prepareWorkspace(workspace, root)
  Bun.spawnSync(["git", "init", "-q", workspace], { stdout: "ignore", stderr: "ignore" })
  Bun.spawnSync(["git", "add", "-A"], { cwd: workspace, stdout: "ignore", stderr: "ignore" })
  Bun.spawnSync(
    ["git", "-c", "user.name=Kilo E2E", "-c", "user.email=e2e@example.invalid", "commit", "-qm", "initial"],
    { cwd: workspace, stdout: "ignore", stderr: "ignore" },
  )
}

async function waitForValue<T>(read: () => Promise<T>, done: (value: T) => boolean, timeout: number, label: string) {
  const deadline = Date.now() + timeout
  let latest: T | undefined
  while (Date.now() < deadline) {
    latest = await read()
    if (done(latest)) return latest
    await Bun.sleep(200)
  }
  throw new Error(`Timed out waiting for ${label}; latest: ${JSON.stringify(latest).slice(0, 1200)}`)
}

async function findSettings(browser: Browser) {
  return await findFrameWhere(
    browser,
    async (frame) => (await bounded(frame.locator('[data-slot="settings-search-slot"]').count().catch(() => 0), 500, 0)) > 0,
    "VS Code v2 Settings webview",
  )
}

export async function findProfile(browser: Browser) {
  return await findFrameWhere(
    browser,
    async (frame) => {
      const text = await bodyText(frame.locator("body"))
      if (/Kilo Profile/i.test(text)) return true
      const buttons = await bounded(
        frame
          .locator('[data-slot="select-select-trigger"]')
          .count()
          .catch(() => 0),
        500,
        0,
      )
      return buttons > 0 && /Log Out|Sign in|Personal Account|Select an account|Managed Policy/i.test(text)
    },
    "VS Code v2 Profile webview",
  )
}

async function refreshUiPolicy(input: {
  page: Page
  browser: Browser
  fixture: ManagedPolicyFixture
  revision: number
}) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    await reloadServer(input.page)
    const target = await chat(input.browser, Math.min(20_000, Math.max(1_000, deadline - Date.now())))
    await openKilo(input.page)
    await waitForConnectedPrompt(target.prompt)
    await waitForModel(target.body).catch(() => undefined)
    if (input.fixture.policyFetches().includes(input.revision)) return target
    await Bun.sleep(300)
  }
  throw new Error(`Policy revision ${input.revision} was not fetched after reloading the extension`)
}

async function runUiCase(scenario: ManifestUiCase, runtime: Runtime): Promise<CaseResult> {
  const shots: string[] = []
  const observed: string[] = []
  const { root, home, workspace, userData } = await prepareRoot(`kmp-ui-${scenario.id.slice(0, 8).toLowerCase()}-`)
  let browser: Browser | undefined
  let editor: Bun.Subprocess | undefined
  let stdout: Promise<string> | undefined
  let stderr: Promise<string> | undefined
  let cancelOutput: (() => void) | undefined
  let fixture: ManagedPolicyFixture | undefined
  let loggedIn = false
  let capture: Page | undefined
  let detach: (() => void) | undefined
  const shoot = screenshotter(runtime, () => capture)
  try {
    initialize(workspace, root)
    const fixtureRef = startManagedPolicyFixture({
      home,
      workspace,
      options: { ...(scenario.fixture ?? {}) },
    })
    fixture = fixtureRef
    fixture.setProfile(scenario.profile ?? { hasPersonalAccount: true })
    fixture.setPolicy({ kind: "document" })
    fixture.setScript([
      { kind: "text", text: `Finished ${scenario.id}.`, usage: { input: 2_000_000, output: 1_500_000 } },
    ])
    const debug = await portForTest()
    if (scenario.loginOnly) {
      await command(runtime.cli, ["account", "login", "--device"], {
        cwd: workspace,
        env: fixture.env,
        signal: runtime.signal,
      })
    } else {
      await enroll(runtime.cli, fixture, workspace, runtime.signal)
    }
    loggedIn = true
    fixture.setPolicy(scenario.policy)
    clearPolicyCache(home)
    const launched = launch(runtime, { workspace, userData, debug, env: fixture.env })
    editor = launched.editor
    stdout = launched.stdout
    stderr = launched.stderr
    cancelOutput = launched.cancelOutput
    detach = bindAbort(runtime, editor, () => browser)
    browser = await connect(debug, {
      launched,
      log: join(runtime.artifactDir, `${scenario.id}.log`),
      signal: runtime.signal,
    })
    const page = await workbench(browser)
    capture = page
    let target: ChatTarget | undefined
    let chatError: unknown
    for (let attempt = 0; attempt < 3 && !target; attempt += 1) {
      await openKilo(page)
      try {
        target = await chat(browser)
      } catch (error) {
        chatError = error
        await openKilo(page)
        await Bun.sleep(500)
      }
    }
    if (!target) throw chatError
    if (scenario.action !== "profile" && scenario.action !== "org-switch") {
      await completeOnboarding(target.body)
      await waitForConnectedPrompt(target.prompt)
    }

    if (scenario.action === "shield") {
      if (scenario.policy.kind === "document") await waitForModel(target.body)
      const button = target.body.locator("button.prompt-status-button").first()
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
      if (visible) await button.hover({ force: true, timeout: 5_000 }).catch(() => undefined)
      else await target.body.locator("button.prompt-more-button").first().click({ timeout: 5_000 }).catch(() => undefined)
      if (scenario.expect.tooltip) {
        const pattern = manifestRegExp(scenario.expect.tooltip)
        const deadline = Date.now() + 10_000
        let text = ""
        while (Date.now() < deadline) {
          text = await bodyText(target.body)
          if (pattern.test(text)) break
          await Bun.sleep(150)
        }
        const matched = text.match(pattern)?.[0]
        observed.push(`tooltip: ${matched ?? text.slice(-400)}`)
        if (!matched && !pattern.test(label ?? "")) {
          throw new Error(`Tooltip ${pattern} not found; aria-label=${label}; body=${text.slice(-600)}`)
        }
      }
      const shot = await shoot(scenario.id)
      if (shot) shots.push(shot)
    } else if (
      scenario.action === "providers" ||
      scenario.action === "autoApproveSettings" ||
      scenario.action === "about"
    ) {
      await openCommand(page, "Settings")
      const settings = await findSettings(browser)
      const tab =
        scenario.action === "providers"
          ? /^Providers$/i
          : scenario.action === "autoApproveSettings"
            ? /^Auto[- ]Approve$/i
            : /^About Kilo Code$/i
      await clickSettingsTab(settings, tab)
      await Bun.sleep(700)
      const text = await settings.locator("body").innerText()
      observed.push(text.slice(0, 1200))
      if (scenario.expect.text && !manifestRegExp(scenario.expect.text).test(text)) {
        throw new Error(
          `Expected ${manifestRegExp(scenario.expect.text)} in settings frame; text:\n${text.slice(0, 1500)}`,
        )
      }
      if (scenario.expect.absent && manifestRegExp(scenario.expect.absent).test(text)) {
        throw new Error(`Unexpected ${manifestRegExp(scenario.expect.absent)} in settings frame; text:\n${text.slice(0, 1500)}`)
      }
      const shot = await shoot(scenario.id)
      if (shot) shots.push(shot)
    } else if (scenario.action === "profile") {
      await openCommand(page, "Profile")
      const profile = await findProfile(browser)
      const text = await profile.locator("body").innerText()
      observed.push(text.slice(0, 1500))
      if (scenario.expect.text && !manifestRegExp(scenario.expect.text).test(text)) {
        throw new Error(`Expected ${manifestRegExp(scenario.expect.text)} in profile; text:\n${text.slice(0, 1500)}`)
      }
      if (scenario.expect.absent && manifestRegExp(scenario.expect.absent).test(text)) {
        throw new Error(`Unexpected ${manifestRegExp(scenario.expect.absent)} in profile; text:\n${text.slice(0, 1500)}`)
      }
      const shot = await shoot(scenario.id)
      if (shot) shots.push(shot)
    } else if (scenario.action === "org-switch") {
      await openCommand(page, "Profile")
      const profile = await findProfile(browser)
      await runOrgSwitch({ scenario, profile, fixture: fixtureRef, shoot, shots, observed })
    } else {
      throw new Error(`Unsupported UI action in standalone case runner: ${String(scenario.action)}`)
    }
    return await finishUiResult({ scenario, shots, observed })
  } catch (error) {
    const shot = await shoot(`${scenario.id}-failed`)
    if (shot) shots.push(shot)
    if (aborted(runtime)) return notRun(scenario.id, scenario.title, "CFG", scenario.attribution)
    return {
      id: scenario.id,
      title: scenario.title,
      group: "CFG",
      result: "failed",
      attribution: scenario.attribution,
      expected: JSON.stringify(scenario.expect),
      screenshots: [...new Set(shots)],
      observed: observed.join("\n").slice(0, 2500),
      error: error instanceof Error ? error.message : String(error),
    }
  } finally {
    detach?.()
    runtime.logs?.push(`${scenario.id}.log`)
    await cleanup({
      cli: runtime.cli,
      failures: runtime.cleanupFailures,
      editor,
      browser,
      stdout,
      stderr,
      cancelOutput,
      log: join(runtime.artifactDir, `${scenario.id}.log`),
      copyLogsFrom: join(root, "user-data", "logs"),
      copyLogsTo: join(runtime.artifactDir, `${scenario.id}-vscode-logs`),
      fixture,
      workspace,
      root,
      loggedIn,
    })
  }
}

async function clickSettingsTab(frame: Frame, match: RegExp) {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const tabs = frame.locator('[role="tab"], button, [role="button"]')
    const count = await bounded(tabs.count().catch(() => 0), 500, 0)
    for (let index = 0; index < count; index += 1) {
      const tab = tabs.nth(index)
      const text = (await bounded(tab.innerText().catch(() => ""), 400, "")).trim()
      const label = (await bounded(tab.getAttribute("aria-label").catch(() => ""), 400, "")) ?? ""
      if (!match.test(text) && !match.test(label.trim())) continue
      if (await tab.click({ timeout: 3_000 }).then(() => true).catch(() => false)) return
    }
    await Bun.sleep(200)
  }
  throw new Error(`Could not click settings tab matching ${match}`)
}

async function runOrgSwitch(input: {
  scenario: ManifestUiCase
  profile: Frame
  fixture: ManagedPolicyFixture
  shoot: (name: string) => Promise<string | undefined>
  shots: string[]
  observed: string[]
}) {
  const { scenario, profile, fixture, shoot, shots, observed } = input
  const text = () => bodyText(profile.locator("body"))
  await waitForValue(text, (value) => value.trim().length > 0, 15_000, "profile panel")
  const trigger = profile.locator('[data-slot="select-select-trigger"]').first()
  await trigger.click({ timeout: 5_000 })
  const option = profile
    .locator('[role="option"], [data-slot="select-select-item"]')
    .filter({ hasText: "Managed Policy Second Org" })
    .first()
  await option.waitFor({ state: "visible", timeout: 10_000 })
  await option.click({ timeout: 5_000 })
  const browserLog = fixture.env.KILO_FAKE_BROWSER_LOG
  const expectedChallenge = scenario.expect.text ? manifestRegExp(scenario.expect.text) : undefined
  const deadline = Date.now() + 20_000
  let authorizationUrl = ""
  let challengeText = ""
  while (Date.now() < deadline) {
    if (browserLog && existsSync(browserLog)) {
      authorizationUrl = readFileSync(browserLog, "utf8").trim()
    }
    challengeText = await text()
    const challengeReady = expectedChallenge ? expectedChallenge.test(challengeText) : challengeText.trim().length > 0
    if (authorizationUrl && challengeReady) break
    await Bun.sleep(150)
  }
  observed.push(`challenge: ${challengeText.slice(0, 700)}`)
  const challengeShot = await shoot(`${scenario.id}-challenge`)
  if (challengeShot) shots.push(challengeShot)
  if (!authorizationUrl) {
    const missing = expectedChallenge ? ` Expected ${expectedChallenge} in the challenge.` : ""
    throw new Error(`Organization switch did not open a browser URL.${missing} Text:\n${challengeText.slice(0, 1200)}`)
  }
  if (scenario.orgSwitch === "cancel") {
    await clickButton(profile.locator("body"), "^Cancel$")
  } else {
    const callback = fixture.authorizeBrowser(authorizationUrl, scenario.orgSwitch ?? "approve")
    const response = await fetch(callback)
    if (!response.ok) throw new Error(`Organization callback returned HTTP ${response.status}`)
  }
  let settled = await text()
  const afterDeadline = Date.now() + 15_000
  while (Date.now() < afterDeadline) {
    settled = await text()
    const afterOk = scenario.expect.textAfter ? manifestRegExp(scenario.expect.textAfter).test(settled) : true
    const absentOk = scenario.expect.absentAfter ? !manifestRegExp(scenario.expect.absentAfter).test(settled) : true
    if (settled.trim().length > 0 && afterOk && absentOk && !authorizationUrl.includes("pending")) break
    await Bun.sleep(200)
  }
  observed.push(`result: ${settled.slice(0, 700)}`)
  const resultShot = await shoot(`${scenario.id}-result`)
  if (resultShot) shots.push(resultShot)
  if (expectedChallenge && !expectedChallenge.test(challengeText)) {
    throw new Error(`Expected ${expectedChallenge} in challenge; text:\n${challengeText.slice(0, 1500)}`)
  }
  if (scenario.expect.textAfter && !manifestRegExp(scenario.expect.textAfter).test(settled)) {
    throw new Error(
      `Expected ${manifestRegExp(scenario.expect.textAfter)} after organization switch; text:\n${settled.slice(0, 1500)}`,
    )
  }
  if (scenario.expect.absentAfter && manifestRegExp(scenario.expect.absentAfter).test(settled)) {
    throw new Error(`Unexpected ${manifestRegExp(scenario.expect.absentAfter)} after switch; text:\n${settled.slice(0, 1500)}`)
  }
}

async function runTurn(input: {
  scenario: ManifestUiCase
  target: ChatTarget
  fixture: ManagedPolicyFixture
  page: Page
  browser: Browser
  runtime: Runtime
  shoot: (name: string) => Promise<string | undefined>
  shots: string[]
  observed: string[]
}) {
  const { scenario, target, fixture, page, browser, runtime, shoot, shots, observed } = input
  const promptText = scenario.prompt ?? "Policy probe"
  await sendPrompt(target.prompt, target.body, `E2E ${scenario.id}: ${promptText}`)
  let after = ""
  if (scenario.expect.errorCard) {
    const pattern = manifestRegExp(scenario.expect.errorCard)
    const cardTexts = await waitForValue(
      async () =>
        await bounded(
          target.body
            .locator(".error-card .error-card-message")
            .allInnerTexts()
            .catch(() => []),
          1_000,
          [] as string[],
        ),
      (texts) => texts.some((value) => pattern.test(value)),
      20_000,
      "in-chat error card",
    )
    after = await bodyText(target.body)
    observed.push(`in-chat error card: ${cardTexts.find((value) => pattern.test(value)) ?? ""}`)
    await waitForIdle(target.body).catch(() => undefined)
    const toastTexts = await bounded(
      target.body
        .locator('[data-component="toast"]')
        .allInnerTexts()
        .catch(() => []),
      1_000,
      [] as string[],
    )
    if (toastTexts.some((value) => pattern.test(value))) {
      throw new Error(`Policy refusal was rendered as a toast: ${toastTexts.join(" | ")}`)
    }
  } else {
    after = await waitForText(
      target.body,
      scenario.expect.text ? manifestRegExp(scenario.expect.text) : new RegExp(`Finished ${scenario.id}\\.`),
      20_000,
      `E2E ${scenario.id}:`,
    )
    observed.push(after.slice(-800))
    await waitForIdle(target.body).catch(() => undefined)
  }
  if (scenario.expect.text && !manifestRegExp(scenario.expect.text).test(after)) {
    throw new Error(`Expected ${manifestRegExp(scenario.expect.text)} after prompt; text:\n${after.slice(-1200)}`)
  }
  let active = target
  if (scenario.resolvePolicy) {
    const revision = fixture.setPolicy(scenario.resolvePolicy)
    active = await refreshUiPolicy({ page, browser, fixture, revision })
    const pattern = scenario.expect.errorCard ?? scenario.expect.text
    if (pattern) {
      await waitForValue(
        () => bodyText(active.body),
        (value) => value.trim().length > 0 && !manifestRegExp(pattern).test(value),
        20_000,
        "in-chat error card to clear after reload",
      )
    }
    const followUp = `E2E ${scenario.id}: recovery probe`
    await sendPrompt(active.prompt, active.body, followUp)
    const final = await waitForText(
      active.body,
      scenario.expect.textAfter ? manifestRegExp(scenario.expect.textAfter) : new RegExp(`Finished ${scenario.id}\\.`),
      20_000,
      followUp,
    )
    await waitForIdle(active.body).catch(() => undefined)
    if (scenario.expect.textAfter && !manifestRegExp(scenario.expect.textAfter).test(final)) {
      throw new Error(`Expected ${manifestRegExp(scenario.expect.textAfter)} after recovery; text:\n${final.slice(-1200)}`)
    }
    if (scenario.expect.errorCard && manifestRegExp(scenario.expect.errorCard).test(final)) {
      throw new Error(`Policy error card text remained after recovery; text:\n${final.slice(-1200)}`)
    }
    observed.push(`recovered: ${final.slice(-300)}`)
    void runtime
  }
  if (scenario.expect.cost) {
    const stats = await waitForValue(
      async () =>
        await bounded(
          active.body
            .evaluate((element) => {
              const node = element.querySelector('[data-slot="session-stats"], [data-slot="task-header-stats"]')
              return node ? (node.textContent ?? "") : ""
            })
            .catch(() => ""),
          1_200,
          "",
        ),
      (value) => value.trim().length > 0,
      15_000,
      "session cost header stats",
    )
    observed.push(`task-header-stats: ${stats}`)
    const hasDollar = /\$\s?\d/.test(stats)
    if (scenario.expect.cost === "visible" && !hasDollar) {
      throw new Error(`No visible dollar control; stats=${JSON.stringify(stats)}`)
    }
    if (scenario.expect.cost === "hidden" && hasDollar) {
      throw new Error(`Expected hidden dollar cost in task header; stats=${JSON.stringify(stats)}`)
    }
  }
  const shot = await shoot(scenario.id)
  if (shot) shots.push(shot)
}

async function finishUiResult(input: {
  scenario: ManifestUiCase
  shots: string[]
  observed: string[]
}): Promise<CaseResult> {
  const { scenario, shots, observed } = input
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
    screenshots: [...new Set(shots)],
    observed: observed.join("\n").slice(0, 2500),
  }
}

export async function runUiScenarios(cases: readonly ManifestUiCase[], runtime: Runtime): Promise<CaseResult[]> {
  const results: CaseResult[] = []
  for (const scenario of cases) {
    if (v2CaseSupport(scenario.id).status === "not_applicable") continue
    if (aborted(runtime)) {
      results.push(notRun(scenario.id, scenario.title, scenario.group, scenario.attribution))
      continue
    }
    console.log(`[policy-e2e] ${scenario.id}: run`)
    if (scenario.action !== "turn") {
      results.push(await runUiCase(scenario, runtime))
      continue
    }
    results.push(await runUiTurnCase(scenario, runtime))
  }
  return results
}

async function runUiTurnCase(scenario: ManifestUiCase, runtime: Runtime): Promise<CaseResult> {
  const shots: string[] = []
  const observed: string[] = []
  const { root, home, workspace, userData } = await prepareRoot(`kmp-ui-${scenario.id.slice(0, 8).toLowerCase()}-`)
  let browser: Browser | undefined
  let editor: Bun.Subprocess | undefined
  let stdout: Promise<string> | undefined
  let stderr: Promise<string> | undefined
  let cancelOutput: (() => void) | undefined
  let fixture: ManagedPolicyFixture | undefined
  let loggedIn = false
  let capture: Page | undefined
  let detach: (() => void) | undefined
  const shoot = screenshotter(runtime, () => capture)
  try {
    initialize(workspace, root)
    const fixtureRef = startManagedPolicyFixture({ home, workspace, options: { ...(scenario.fixture ?? {}) } })
    fixture = fixtureRef
    fixture.setProfile(scenario.profile ?? { hasPersonalAccount: true })
    fixture.setPolicy(scenario.policy)
    fixture.setScript([{ kind: "text", text: `Finished ${scenario.id}.`, usage: { input: 2_000_000, output: 1_500_000 } }])
    const debug = await portForTest()
    await enroll(runtime.cli, fixtureRef, workspace, runtime.signal)
    loggedIn = true
    clearPolicyCache(home)
    const launched = launch(runtime, { workspace, userData, debug, env: fixtureRef.env })
    editor = launched.editor
    stdout = launched.stdout
    stderr = launched.stderr
    cancelOutput = launched.cancelOutput
    detach = bindAbort(runtime, editor, () => browser)
    browser = await connect(debug, {
      launched,
      log: join(runtime.artifactDir, `${scenario.id}.log`),
      signal: runtime.signal,
    })
    const page = await workbench(browser)
    capture = page
    await openKilo(page)
    const target = await chat(browser)
    await completeOnboarding(target.body)
    await waitForConnectedPrompt(target.prompt)
    await waitForModel(target.body)
    await runTurn({ scenario, target, fixture: fixtureRef, page, browser, runtime, shoot, shots, observed })
    return await finishUiResult({ scenario, shots, observed })
  } catch (error) {
    const shot = await shoot(`${scenario.id}-failed`)
    if (shot) shots.push(shot)
    if (aborted(runtime)) return notRun(scenario.id, scenario.title, "CFG", scenario.attribution)
    return {
      id: scenario.id,
      title: scenario.title,
      group: "CFG",
      result: "failed",
      attribution: scenario.attribution,
      expected: JSON.stringify(scenario.expect),
      screenshots: [...new Set(shots)],
      observed: observed.join("\n").slice(0, 2500),
      error: error instanceof Error ? error.message : String(error),
    }
  } finally {
    detach?.()
    runtime.logs?.push(`${scenario.id}.log`)
    await cleanup({
      cli: runtime.cli,
      failures: runtime.cleanupFailures,
      editor,
      browser,
      stdout,
      stderr,
      cancelOutput,
      log: join(runtime.artifactDir, `${scenario.id}.log`),
      copyLogsFrom: join(root, "user-data", "logs"),
      copyLogsTo: join(runtime.artifactDir, `${scenario.id}-vscode-logs`),
      fixture,
      workspace,
      root,
      loggedIn,
    })
  }
}

