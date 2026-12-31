import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { Browser, Frame, Page } from "playwright-core"
import {
  clearPolicyCache,
  organizationID,
  prepareWorkspace,
  startManagedPolicyFixture,
  type ManagedPolicyFixture,
} from "@kilocode/kilo-e2e/managed-policy/fixture"
import type { ManifestHistoryCase } from "@kilocode/kilo-e2e/managed-policy"
import {
  aborted,
  bindAbort,
  bodyText,
  bounded,
  chat,
  cleanup,
  clickButton,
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
  waitForConnectedPrompt,
  waitForModel,
  workbench,
  type Runtime,
} from "./helpers"
import type { CaseResult } from "./report"
import { findProfile } from "./ui"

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

const SECOND_ORGANIZATION_ID = "a4e2b3c5-0d1f-4a7b-9d2e-6f8a1c3b5d7e"

function cloudSession(id: string, title: string, organization: string | null, cost = 42.5) {
  return {
    id,
    organization,
    title,
    messages: [
      {
        id: `${id}-user`,
        role: "user" as const,
        text: `Cloud prompt for ${title}`,
      },
      {
        id: `${id}-assistant`,
        role: "assistant" as const,
        text: `Cloud answer for ${title}`,
        cost,
        tokens: { input: 2_000_000, output: 1_500_000 },
      },
    ],
  }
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

async function switchProfileOrganization(input: {
  page: Page
  browser: Browser
  fixture: ManagedPolicyFixture
  organizationName: string
  shoot: (name: string) => Promise<string | undefined>
  shots: string[]
  shotName: string
}) {
  const { page, browser, fixture, organizationName, shoot, shots, shotName } = input
  await openCommand(page, "Profile")
  const profile = await findProfile(browser)
  const trigger = profile.locator('[data-slot="select-select-trigger"]').first()
  await trigger.click({ timeout: 5_000 })
  const option = profile
    .locator('[role="option"], [data-slot="select-select-item"]')
    .filter({ hasText: organizationName })
    .first()
  await option.waitFor({ state: "visible", timeout: 10_000 })
  await option.click({ timeout: 5_000 })
  const deadline = Date.now() + 20_000
  let url = ""
  while (Date.now() < deadline) {
    if (existsSync(fixture.browserLog)) url = readFileSync(fixture.browserLog, "utf8").trim()
    if (url) break
    await Bun.sleep(150)
  }
  if (!url) throw new Error(`Organization switch to ${organizationName} did not open a browser URL`)
  const callback = fixture.authorizeBrowser(url, "approve")
  const response = await fetch(callback)
  if (!response.ok) throw new Error(`Organization callback returned HTTP ${response.status}`)
  const text = await waitForValue(
    () => bodyText(profile.locator("body")),
    (value) => value.includes(organizationName),
    15_000,
    `profile to select ${organizationName}`,
  )
  const shot = await shoot(shotName)
  if (shot) shots.push(shot)
  return text
}

async function findAgentManager(browser: Browser, timeout = 20_000) {
  return await findFrameWhere(
    browser,
    async (frame) => {
      const marker = await bounded(
        frame
          .locator(".am-sidebar, .am-chat-region, .am-empty-state")
          .count()
          .catch(() => 0),
        500,
        0,
      )
      if (marker > 0) return true
      return /Agent Manager|Worktrees|Show History/i.test(await bodyText(frame.locator("body")))
    },
    "Agent Manager webview",
    timeout,
  )
}

async function openSidebarHistory(page: Page, browser: Browser) {
  await openCommand(page, "Session History")
  return await findFrameWhere(
    browser,
    async (frame) => (await bounded(frame.locator(".history-view").count().catch(() => 0), 500, 0)) > 0,
    "sidebar history view",
  )
}

async function openAgentManager(page: Page, browser: Browser) {
  await openCommand(page, "Agent Manager")
  const manager = await findAgentManager(browser)
  await waitForText(manager, /Agent Manager|Worktrees|Show History|Sessions/i, 15_000)
  return manager
}

async function waitForText(frame: Frame, pattern: RegExp, timeout = 10_000) {
  const deadline = Date.now() + timeout
  let text = ""
  while (Date.now() < deadline) {
    text = await bodyText(frame.locator("body"))
    if (pattern.test(text)) return text
    await Bun.sleep(200)
  }
  throw new Error(`Timed out waiting for ${pattern} in webview; text:\n${text.slice(-1200)}`)
}

async function historyOpen(manager: Frame) {
  return (await bounded(manager.locator(".history-view").count().catch(() => 0), 500, 0)) > 0
}

async function openManagerHistory(manager: Frame) {
  if (!(await historyOpen(manager))) {
    const clicked = await bounded(
      manager
        .locator("body")
        .evaluate((element) => {
          const target = [...element.querySelectorAll<HTMLButtonElement>("button, [role='button']")].find((button) =>
            /Show History|History/i.test(
              `${button.getAttribute("aria-label") ?? ""} ${button.getAttribute("title") ?? ""} ${
                button.textContent ?? ""
              }`,
            ),
          )
          target?.click()
          return Boolean(target)
        }),
      2_000,
      false,
    )
    if (!clicked) {
      const deadline = Date.now() + 10_000
      let attempted = false
      let clickError: unknown
      while (Date.now() < deadline && !attempted) {
        const button = manager
          .locator("button")
          .filter({ hasText: /Show History|History/i })
          .first()
        const icon = manager.locator('[aria-label="Show History"], [title="Show History"]').first()
        try {
          if (await button.isVisible().catch(() => false)) {
            await button.click({ timeout: 3_000 })
            attempted = true
          } else if (await icon.isVisible().catch(() => false)) {
            await icon.click({ timeout: 3_000 })
            attempted = true
          } else {
            await Bun.sleep(200)
          }
        } catch (error) {
          clickError = error
          break
        }
      }
      if (clickError) {
        throw new Error(
          `Agent Manager Show History click failed: ${clickError instanceof Error ? clickError.message : String(clickError)}`,
        )
      }
      if (!attempted) {
        throw new Error(
          `Agent Manager did not expose a Show History control; text:\n${(await bodyText(manager.locator("body"))).slice(-1200)}`,
        )
      }
    }
  }
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    if (await historyOpen(manager)) return
    await Bun.sleep(150)
  }
  throw new Error("Agent Manager history view did not open")
}

function visibleCloudText(text: string, titles: readonly string[]) {
  return titles.filter((title) => text.includes(title))
}

async function runHistoryCase(scenario: ManifestHistoryCase, runtime: Runtime): Promise<CaseResult> {
  const id = scenario.id
  const shots: string[] = []
  const observed: string[] = []
  const { root, home, workspace, userData } = await prepareRoot(`kmp-hist-${id.slice(0, 6).toLowerCase()}-`)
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
  const firstOrgTitles = ["Cloud org permitted session", "Cloud org hidden session"]
  const secondOrgTitle = "Cloud second org session"
  const titles = [...firstOrgTitles]
  try {
    initialize(workspace, root)
    const fixtureRef = startManagedPolicyFixture({
      home,
      workspace,
      options: { multiOrganization: id === "HIST-02-org-history-scope-reconnect-expiry" },
    })
    fixture = fixtureRef
    fixture.setProfile({ hasPersonalAccount: true })
    fixture.setCloudSessions([
      cloudSession("cloud-org-permitted", firstOrgTitles[0]!, organizationID),
      cloudSession("cloud-org-hidden", firstOrgTitles[1]!, organizationID),
      ...(id === "HIST-02-org-history-scope-reconnect-expiry"
        ? [cloudSession("cloud-second-org", secondOrgTitle, SECOND_ORGANIZATION_ID, 99)]
        : []),
    ])
    fixture.setPolicy({
      kind: "document",
      layers: [{ schema_version: 2 }],
      ...(id === "HIST-01-org-history-visibility"
        ? {}
        : { configuration: { hide_session_dollar_values: true } }),
      maxAgeSeconds: 60,
    })
    fixture.setScript([{ kind: "text", text: "History probe.", usage: { input: 2_000_000, output: 1_500_000 } }])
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
      log: join(runtime.artifactDir, `${id}.log`),
      signal: runtime.signal,
    })
    const page = await workbench(browser)
    capture = page
    await openKilo(page)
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
    await completeOnboarding(target.body)
    await waitForConnectedPrompt(target.prompt)
    await waitForModel(target.body)

    if (id === "HIST-03-org-history-agent-manager-restore") {
      const manager = await openAgentManager(page, browser)
      await openManagerHistory(manager)
      const managerHistory = await bodyText(manager.locator("body"))
      observed.push(`Agent Manager history:\n${managerHistory.slice(-600)}`)
      const managerShot = await shoot(`${id}-agent-manager`)
      if (managerShot) shots.push(managerShot)
      const callsBefore = fixtureRef.cloudCalls().length
      await browser.close()
      browser = undefined
      capture = undefined
      detach?.()
      const failuresBefore = runtime.cleanupFailures?.length ?? 0
      await cleanup({
        cli: runtime.cli,
        failures: runtime.cleanupFailures,
        editor,
        stdout,
        stderr,
        cancelOutput,
        log: join(runtime.artifactDir, `${id}-first.log`),
        fixture: undefined,
        workspace,
        root: undefined,
        loggedIn: false,
      })
      if ((runtime.cleanupFailures?.length ?? 0) > failuresBefore) {
        throw new Error(
          `Intermediate cleanup failed: ${runtime.cleanupFailures?.slice(failuresBefore).join("; ") ?? "cleanup failure"}`,
        )
      }
      editor = undefined
      const restoredPort = await portForTest()
      const relaunched = launch(runtime, { workspace, userData, debug: restoredPort, env: fixtureRef.env })
      editor = relaunched.editor
      stdout = relaunched.stdout
      stderr = relaunched.stderr
      cancelOutput = relaunched.cancelOutput
      detach = bindAbort(runtime, editor, () => browser)
      browser = await connect(restoredPort, {
        launched: relaunched,
        log: join(runtime.artifactDir, `${id}-restored.log`),
        signal: runtime.signal,
      })
      const restoredPage = await workbench(browser)
      capture = restoredPage
      await openKilo(restoredPage)
      const restoredManager = await openAgentManager(restoredPage, browser)
      await openManagerHistory(restoredManager)
      const restoredText = await bodyText(restoredManager.locator("body"))
      observed.push(`restored Agent Manager history:\n${restoredText.slice(-600)}`)
      const restoredShot = await shoot(`${id}-restored`)
      if (restoredShot) shots.push(restoredShot)
      const shown = visibleCloudText(`${managerHistory}\n${restoredText}`, titles)
      const hasMoney = /\$\s?\d/.test(`${managerHistory}\n${restoredText}`)
      const calls = fixtureRef.cloudCalls().length - callsBefore
      if (!shown.length || calls === 0) {
        throw new Error(
          `v2 Agent Manager history has no cloud-session surface: cloud requests=${calls}, matched cloud titles=${JSON.stringify(
            shown,
          )}, dollar amount visible=${hasMoney}; observed=${JSON.stringify(
            `${managerHistory}\n${restoredText}`.slice(-800),
          )}`,
        )
      }
      if (hasMoney) throw new Error("Agent Manager cloud history rendered a dollar amount while policy hides money")
      await verifyTokens(restoredManager)
      return {
        id,
        title: scenario.title,
        group: "HIST",
        result: "passed",
        attribution: scenario.attribution,
        expected: scenario.expected ?? "",
        screenshots: [...new Set(shots)],
        observed: observed.join("\n").slice(0, 2500),
      }
    }

    if (id === "HIST-02-org-history-scope-reconnect-expiry") {
      const orgProfile = await switchProfileOrganization({
        page,
        browser,
        fixture: fixtureRef,
        organizationName: "Managed Policy Second Org",
        shoot,
        shots,
        shotName: `${id}-second-org`,
      })
      observed.push(`organization switch: ${orgProfile.slice(0, 500)}`)
      const expiryRevision = fixtureRef.setPolicy({
        kind: "document",
        layers: [{ schema_version: 2 }],
        configuration: { hide_session_dollar_values: true },
        maxAgeSeconds: 8,
      })
      await reloadServer(page)
      await openKilo(page)
      const refreshed = await chat(browser, 20_000)
      await waitForConnectedPrompt(refreshed.prompt)
      await waitForModel(refreshed.body).catch(() => undefined)
      const fetched = await waitForValue(
        async () => fixtureRef.policyFetches(),
        (fetches) => fetches.includes(expiryRevision),
        20_000,
        `short-lived policy revision ${expiryRevision} to be fetched`,
      )
      const waitedMs = 8_500
      await Bun.sleep(waitedMs)
      fixtureRef.setPolicy({ kind: "unavailable" })
      observed.push(
        `short policy expiry: revision=${expiryRevision} fetched=${JSON.stringify(fetched)} waited=${waitedMs}ms; reconnect follows`,
      )
      const callsBefore = fixtureRef.cloudCalls().length
      await browser.close()
      browser = undefined
      capture = undefined
      detach?.()
      const failuresBefore = runtime.cleanupFailures?.length ?? 0
      await cleanup({
        cli: runtime.cli,
        failures: runtime.cleanupFailures,
        editor,
        stdout,
        stderr,
        cancelOutput,
        log: join(runtime.artifactDir, `${id}-first.log`),
        fixture: undefined,
        workspace,
        root: undefined,
        loggedIn: false,
      })
      if ((runtime.cleanupFailures?.length ?? 0) > failuresBefore) {
        throw new Error(
          `Intermediate cleanup failed: ${runtime.cleanupFailures?.slice(failuresBefore).join("; ") ?? "cleanup failure"}`,
        )
      }
      editor = undefined
      const reconnectPort = await portForTest()
      const relaunched = launch(runtime, { workspace, userData, debug: reconnectPort, env: fixtureRef.env })
      editor = relaunched.editor
      stdout = relaunched.stdout
      stderr = relaunched.stderr
      cancelOutput = relaunched.cancelOutput
      detach = bindAbort(runtime, editor, () => browser)
      browser = await connect(reconnectPort, {
        launched: relaunched,
        log: join(runtime.artifactDir, `${id}-reconnect.log`),
        signal: runtime.signal,
      })
      const reconnectedPage = await workbench(browser)
      capture = reconnectedPage
      await openKilo(reconnectedPage)
      const history = await openSidebarHistory(reconnectedPage, browser)
      const text = await bodyText(history.locator("body"))
      observed.push(`after expiry and reconnect sidebar history:\n${text.slice(-600)}`)
      const historyShot = await shoot(`${id}-reconnected`)
      if (historyShot) shots.push(historyShot)
      const shown = text.includes(secondOrgTitle) ? [secondOrgTitle] : []
      const leaked = visibleCloudText(text, firstOrgTitles)
      const calls = fixtureRef.cloudCalls().length - callsBefore
      if (leaked.length) {
        throw new Error(
          `Second-org history retained first-org cloud sessions after organization switch and reconnect: ${JSON.stringify(
            leaked,
          )}`,
        )
      }
      if (!shown.length || calls === 0) {
        throw new Error(
          `v2 VS Code sidebar history has no Cloud history surface after organization switch, short policy expiry (revision ${expiryRevision}) and reconnect: cloud requests=${calls}, second-org title visible=${shown.length > 0}, leaked first-org titles=${JSON.stringify(
            leaked,
          )}, dollar amount visible=${/\$\s?\d/.test(text)}; observed=${JSON.stringify(text.slice(-500))}`,
        )
      }
      if (/\$\s?\d/.test(text)) throw new Error("Restricted organization history rendered a dollar amount after expiry and reconnect")
      if (!/Tokens/i.test(text)) throw new Error("History did not keep token usage visible after expiry and reconnect")
      return {
        id,
        title: scenario.title,
        group: "HIST",
        result: "passed",
        attribution: scenario.attribution,
        expected: scenario.expected ?? "",
        screenshots: [...new Set(shots)],
        observed: observed.join("\n").slice(0, 2500),
      }
    }

    const history = await openSidebarHistory(page, browser)
    const text = await bodyText(history.locator("body"))
    observed.push(`sidebar history:\n${text.slice(-800)}`)
    const historyShot = await shoot(`${id}-history`)
    if (historyShot) shots.push(historyShot)
    const shown = visibleCloudText(text, titles)
    const calls = fixtureRef.cloudCalls().length
    if (!shown.length || calls === 0) {
      await clickButton(history.locator("body"), "^More actions$")
      throw new Error(
        `v2 VS Code sidebar history has no Cloud history surface: cloud requests=${calls}, matched cloud titles=${JSON.stringify(
          shown,
        )}, dollar amount visible=${/\$\s?\d/.test(text)}; observed=${JSON.stringify(text.slice(-600))}`,
      )
    }
    const hide = id !== "HIST-01-org-history-visibility"
    if (hide && /\$\s?\d/.test(text)) throw new Error("Restricted organization history rendered a dollar amount")
    if (!hide && !/\$\s?\d/.test(text)) throw new Error("Permitted organization history did not render a dollar amount")
    if (!/Tokens/i.test(text)) throw new Error("History did not keep token usage visible")
    const exports = fixtureRef.cloudExports()
    if (exports.length && !JSON.stringify(exports).includes("42.5")) {
      throw new Error("Raw cloud response export changed; expected the raw 42.5 cost to stay intact")
    }
    return {
      id,
      title: scenario.title,
      group: "HIST",
      result: "passed",
      attribution: scenario.attribution,
      expected: scenario.expected ?? "",
      screenshots: [...new Set(shots)],
      observed: observed.join("\n").slice(0, 2500),
    }
  } catch (error) {
    const shot = await shoot(`${id}-failed`)
    if (shot) shots.push(shot)
    if (aborted(runtime)) return notRun(id, scenario.title, "HIST", scenario.attribution)
    return {
      id,
      title: scenario.title,
      group: "HIST",
      result: "failed",
      attribution: scenario.attribution,
      expected: scenario.expected ?? "",
      screenshots: [...new Set(shots)],
      observed: observed.join("\n").slice(0, 2500),
      error: error instanceof Error ? error.message : String(error),
    }
  } finally {
    detach?.()
    runtime.logs?.push(`${id}.log`)
    await cleanup({
      cli: runtime.cli,
      failures: runtime.cleanupFailures,
      editor,
      browser,
      stdout,
      stderr,
      cancelOutput,
      log: join(runtime.artifactDir, `${id}.log`),
      copyLogsFrom: join(root, "user-data", "logs"),
      copyLogsTo: join(runtime.artifactDir, `${id}-vscode-logs`),
      fixture,
      workspace,
      root,
      loggedIn,
    })
  }
}

async function verifyTokens(frame: Frame) {
  const text = await bodyText(frame.locator("body"))
  if (!/Tokens/i.test(text) || !/2\.0M/.test(text) || !/1\.5M/.test(text)) {
    throw new Error("Agent Manager history did not keep token usage visible")
  }
}

export async function runHistoryScenarios(cases: readonly ManifestHistoryCase[], runtime: Runtime): Promise<CaseResult[]> {
  const results: CaseResult[] = []
  for (const scenario of cases) {
    if (aborted(runtime)) {
      results.push(notRun(scenario.id, scenario.title, "HIST", scenario.attribution))
      continue
    }
    console.log(`[policy-e2e] ${scenario.id}: run`)
    results.push(await runHistoryCase(scenario, runtime))
  }
  return results
}
