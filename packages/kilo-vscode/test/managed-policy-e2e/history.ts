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
  screenshotter,
  waitForConnectedPrompt,
  waitForModel,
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

function cloudSession(id: string, title: string, organization: string | null) {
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
        cost: 42.5,
        tokens: { input: 2_000_000, output: 1_500_000 },
      },
    ],
  }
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

async function openManagerHistory(manager: Frame) {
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
      })
      .catch(() => false),
    2_000,
    false,
  )
  if (!clicked) {
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      if ((await bounded(manager.locator(".history-view").count().catch(() => 0), 500, 0)) > 0) return
      const button = manager
        .locator("button")
        .filter({ hasText: /Show History|History/i })
        .first()
      if (await button.isVisible().catch(() => false)) {
        await button.click({ timeout: 3_000 }).catch(() => undefined)
        return
      }
      const icon = manager.locator('[aria-label="Show History"], [title="Show History"]').first()
      if (await icon.isVisible().catch(() => false)) {
        await icon.click({ timeout: 3_000 }).catch(() => undefined)
        return
      }
      await Bun.sleep(200)
    }
    throw new Error(`Agent Manager did not expose a Show History control; text:\n${(await bodyText(manager.locator("body"))).slice(-1200)}`)
  }
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    if ((await bounded(manager.locator(".history-view").count().catch(() => 0), 500, 0)) > 0) return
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
  let fixture: ManagedPolicyFixture | undefined
  let loggedIn = false
  let capture: Page | undefined
  let detach: (() => void) | undefined
  const shoot = screenshotter(runtime, () => capture)
  const titles = ["Cloud org permitted session", "Cloud org hidden session"]
  try {
    initialize(workspace, root)
    const fixtureRef = startManagedPolicyFixture({ home, workspace, options: {} })
    fixture = fixtureRef
    fixture.setProfile({ hasPersonalAccount: true })
    fixture.setCloudSessions([
      cloudSession("cloud-org-permitted", titles[0]!, organizationID),
      cloudSession("cloud-org-hidden", titles[1]!, organizationID),
    ])
    fixture.setPolicy({
      kind: "document",
      layers: [{ schema_version: 2 }],
      configuration: id === "HIST-01-org-history-visibility" ? {} : { hide_session_dollar_values: true },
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
      await cleanup({
        cli: runtime.cli,
        editor,
        stdout,
        stderr,
        log: join(runtime.artifactDir, `${id}-first.log`),
        fixture: undefined,
        workspace,
        root: undefined,
        loggedIn: false,
      })
      editor = undefined
      const restoredPort = await portForTest()
      const relaunched = launch(runtime, { workspace, userData, debug: restoredPort, env: fixtureRef.env })
      editor = relaunched.editor
      stdout = relaunched.stdout
      stderr = relaunched.stderr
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
      await verifyTokens(manager)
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
