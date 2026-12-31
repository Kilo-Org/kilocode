import { join } from "node:path"
import type { Browser, Frame, Page } from "playwright-core"
import {
  clearPolicyCache,
  prepareWorkspace,
  startManagedPolicyFixture,
  type ManagedPolicyFixture,
} from "@kilocode/kilo-e2e/managed-policy/fixture"
import type { ManifestReloadCase } from "@kilocode/kilo-e2e/managed-policy"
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
  runPaletteCommand,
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

async function reloadPolicy(input: {
  page: Page
  browser: Browser
  fixture: ManagedPolicyFixture
  revision: number
  target: ChatTarget
}): Promise<ChatTarget> {
  const deadline = Date.now() + 30_000
  let current = input.target
  while (Date.now() < deadline) {
    if (input.fixture.policyFetches().includes(input.revision)) return current
    await waitForIdle(current.body).catch(() => undefined)
    await runPaletteCommand(input.page, "Restart Server")
    await Bun.sleep(1_200)
    await openKilo(input.page)
    current = await chat(input.browser, 20_000)
    await waitForConnectedPrompt(current.prompt)
    await waitForModel(current.body).catch(() => undefined)
    if (input.fixture.policyFetches().includes(input.revision)) return current
  }
  throw new Error(`Reload control did not fetch policy revision ${input.revision}`)
}

async function headerStats(target: ChatTarget) {
  return await bounded(
    target.body
      .evaluate((element) => {
        const node = element.querySelector('[data-slot="task-header-stats"]')
        return node ? (node.textContent ?? "") : ""
      })
      .catch(() => ""),
    1_200,
    "",
  )
}

async function openModelPicker(target: ChatTarget) {
  const button = target.body.locator('button[aria-label^="Select model:"]').first()
  await button.click({ timeout: 5_000 })
  await Bun.sleep(300)
}

async function modelPickerText(target: ChatTarget) {
  return await bodyText(target.body)
}

async function closeModelPicker(target: ChatTarget) {
  await target.body
    .evaluate((element) => {
      element.ownerDocument.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    .catch(() => undefined)
  await Bun.sleep(150)
}

async function findSettings(browser: Browser) {
  return await findFrameWhere(
    browser,
    async (frame) => (await bounded(frame.locator('[data-slot="settings-search-slot"]').count().catch(() => 0), 500, 0)) > 0,
    "VS Code v2 Settings webview",
  )
}

async function clickTab(frame: Frame, match: RegExp) {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const tabs = frame.locator('[role="tab"], button, [role="button"]')
    const count = await bounded(tabs.count().catch(() => 0), 500, 0)
    for (let index = 0; index < count; index += 1) {
      const tab = tabs.nth(index)
      const text = (await bounded(tab.innerText().catch(() => ""), 400, "")).trim()
      if (!match.test(text)) continue
      if (await tab.click({ timeout: 3_000 }).then(() => true).catch(() => false)) return
    }
    await Bun.sleep(200)
  }
  throw new Error(`Could not click settings tab matching ${match}`)
}

type ShieldState = { label: string; pressed: string; text: string }

async function readShieldState(target: ChatTarget): Promise<ShieldState> {
  const shield = target.body.locator("button.prompt-status-button").first()
  const label = (await bounded(shield.getAttribute("aria-label").catch(() => ""), 500, "")) ?? ""
  const pressed = (await bounded(shield.getAttribute("aria-pressed").catch(() => ""), 500, "")) ?? ""
  const visible = await bounded(shield.isVisible().catch(() => false), 1_000, false)
  if (visible) await shield.hover({ force: true, timeout: 5_000 }).catch(() => undefined)
  else await target.body.locator("button.prompt-more-button").first().click({ timeout: 5_000 }).catch(() => undefined)
  const text = await bodyText(target.body)
  return { label, pressed, text }
}

function shieldSummary(state: ShieldState) {
  return `label=${state.label || "(none)"} pressed=${state.pressed || "(none)"} tooltip=${
    /Your organization requires manual approvals[^\n]*/i.exec(state.text)?.[0] ?? "(organization-policy wording absent)"
  }`
}

async function runReloadCase(scenario: ManifestReloadCase, runtime: Runtime): Promise<CaseResult> {
  const id = scenario.id
  const shots: string[] = []
  const observed: string[] = []
  const { root, home, workspace, userData } = await prepareRoot(`kmp-reload-${id.slice(0, 6).toLowerCase()}-`)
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
  const expected =
    id === "RL-01-reload-policy-ui"
      ? "settings notice, auto-approve shield state, and model picker refresh in both directions"
      : id === "RL-02-reload-dollars"
        ? "session cost hides and restores after reload"
        : id === "RL-03-policy-revision-mid-prompt"
          ? "stale once-approval is refused with the changed-policy message"
          : "unrestricted-mode tooltip appears and clears after reload"
  try {
    initialize(workspace, root)
    const uiProbe = id === "RL-01-reload-policy-ui"
    const dollarsProbe = id === "RL-02-reload-dollars"
    const revisionProbe = id === "RL-03-policy-revision-mid-prompt"
    const unrestrictedProbe = id === "RL-04-reload-unrestricted"
    const fixtureRef = startManagedPolicyFixture({ home, workspace, options: { byok: uiProbe } })
    fixture = fixtureRef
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
    await Bun.sleep(1000)

    let active: ChatTarget = target
    if (uiProbe) {
      await openCommand(page, "Settings")
      const settings = await findSettings(browser)
      await clickTab(settings, /^Providers$/i)
      const settingsText = () => bodyText(settings.locator("body"))
      const notice = /Your organization restricts local inference credentials/i
      await waitForValue(settingsText, (text) => text.trim().length > 0, 15_000, "Providers settings page")
      if (notice.test(await settingsText())) {
        throw new Error("BYOK restriction notice was present before the policy change")
      }
      observed.push("before: Providers settings shows no BYOK restriction")
      const beforeShot = await shoot(`${id}-before`)
      if (beforeShot) shots.push(beforeShot)
      await openModelPicker(active)
      await waitForValue(
        () => modelPickerText(active),
        (text) => /BYOK Fixture Model/i.test(text),
        10_000,
        "initial model picker to include the BYOK fixture model",
      )
      observed.push("before: model picker includes BYOK fixture model")
      await closeModelPicker(active)
      const shieldBefore = await readShieldState(active)
      observed.push(`before: shield ${shieldSummary(shieldBefore)}`)

      const revised = fixtureRef.setPolicy({
        kind: "document",
        configuration: { disable_client_byok: true, disable_auto_approve: true },
        maxAgeSeconds: 300,
      })
      active = await reloadPolicy({ page, browser, fixture: fixtureRef, revision: revised, target: active })
      await waitForValue(settingsText, (text) => notice.test(text), 8_000, "Providers BYOK notice after reload")
      observed.push("restricted: Providers settings refreshed with BYOK restriction notice")
      const policyCopy = /Your organization requires manual approvals/i
      const policySignal = (state: ShieldState) =>
        policyCopy.test(state.text) ||
        policyCopy.test(state.label) ||
        state.label !== shieldBefore.label ||
        state.pressed !== shieldBefore.pressed
      let shieldAfter: ShieldState
      try {
        shieldAfter = await waitForValue(
          () => readShieldState(active),
          policySignal,
          8_000,
          "auto-approve policy-specific signal after reload",
        )
      } catch {
        shieldAfter = await readShieldState(active)
        throw new Error(
          `v2 auto-approve shield exposes no policy-specific signal after disable_auto_approve reload: before ${shieldSummary(
            shieldBefore,
          )}; after ${shieldSummary(shieldAfter)}`,
        )
      }
      observed.push(`restricted: shield ${shieldSummary(shieldAfter)}`)
      await openModelPicker(active)
      await waitForValue(
        () => modelPickerText(active),
        (text) => /Managed Policy Model/i.test(text) && !/BYOK Fixture Model/i.test(text),
        15_000,
        "model picker hides BYOK fixture model under disable_client_byok",
      )
      await closeModelPicker(active)
      const restrictedShot = await shoot(`${id}-restricted`)
      if (restrictedShot) shots.push(restrictedShot)
      const restoredRevision = fixtureRef.setPolicy({ kind: "document", maxAgeSeconds: 300 })
      active = await reloadPolicy({ page, browser, fixture: fixtureRef, revision: restoredRevision, target: active })
      await waitForValue(
        settingsText,
        (text) => text.trim().length > 0 && !notice.test(text),
        8_000,
        "Providers BYOK notice to clear after reload",
      )
      await openModelPicker(active)
      await waitForValue(
        () => modelPickerText(active),
        (text) => /BYOK Fixture Model/i.test(text),
        15_000,
        "model picker to restore BYOK fixture model",
      )
      await closeModelPicker(active)
      await shoot(`${id}-restored`)
    } else if (dollarsProbe) {
      const prompt = `E2E ${id}: dollar visibility probe`
      await sendPrompt(active.prompt, active.body, prompt)
      await waitForText(active.body, new RegExp(`Finished ${id}\\.`), 25_000, prompt)
      await waitForIdle(active.body).catch(() => undefined)
      const stats = await waitForValue(() => headerStats(active), (text) => /\$\s?\d/.test(text), 15_000, "session cost")
      observed.push(`before: task-header-stats=${stats}`)
      const beforeShot = await shoot(`${id}-before`)
      if (beforeShot) shots.push(beforeShot)
      const hiddenRevision = fixtureRef.setPolicy({
        kind: "document",
        configuration: { hide_session_dollar_values: true },
        maxAgeSeconds: 300,
      })
      active = await reloadPolicy({ page, browser, fixture: fixtureRef, revision: hiddenRevision, target: active })
      const hiddenStats = await waitForValue(
        () => headerStats(active),
        (text) => text.trim().length > 0 && !/\$\s?\d/.test(text),
        8_000,
        "session cost to disappear after reload",
      )
      observed.push(`hidden: task-header-stats=${hiddenStats}`)
      const hiddenShot = await shoot(`${id}-hidden`)
      if (hiddenShot) shots.push(hiddenShot)
      const restoredRevision = fixtureRef.setPolicy({ kind: "document", maxAgeSeconds: 300 })
      active = await reloadPolicy({ page, browser, fixture: fixtureRef, revision: restoredRevision, target: active })
      const restoredStats = await waitForValue(
        () => headerStats(active),
        (text) => /\$\s?\d/.test(text),
        15_000,
        "session cost to reappear after reload",
      )
      observed.push(`restored: task-header-stats=${restoredStats}`)
      await shoot(`${id}-restored`)
    } else if (revisionProbe) {
      const prompt = `E2E ${id}: policy revision probe`
      await sendPrompt(active.prompt, active.body, prompt)
      let after = ""
      const allowDeadline = Date.now() + 20_000
      while (Date.now() < allowDeadline) {
        const full = await bodyText(active.body)
        const index = full.lastIndexOf(prompt)
        after = index >= 0 ? full.slice(index) : full
        if (/Permission required|one-time approval/i.test(after) && /Allow once/i.test(after)) break
        await Bun.sleep(200)
      }
      if (!/Permission required|one-time approval/i.test(after) || !/Allow once/i.test(after)) {
        throw new Error(`Expected managed approval prompt before policy change; text:\n${after.slice(-1000)}`)
      }
      const promptShot = await shoot(`${id}-prompt`)
      if (promptShot) shots.push(promptShot)
      const revised = fixtureRef.setPolicy({
        kind: "document",
        layers: [{ schema_version: 2, tools: { read: "allow" } }],
        maxAgeSeconds: 300,
      })
      const clicked = await clickButton(active.body, "^Allow once$")
      if (!clicked) throw new Error("Allow once button was not clickable")
      await waitForText(active.body, new RegExp(`Finished ${id}\\.`), 25_000, prompt).catch(() => undefined)
      await waitForIdle(active.body).catch(() => undefined)
      const finalText = await bodyText(active.body)
      const changed =
        /Organization permission policy changed before execution\. Retry the operation for a new authorization\./i
      if (!changed.test(finalText) && !changed.test(fixtureRef.toolResults().join("\n"))) {
        throw new Error(
          `Expected changed-policy refusal; text:\n${finalText.slice(-1200)}; tool results=${fixtureRef.toolResults().join(" | ").slice(-500)}`,
        )
      }
      if (!fixtureRef.policyFetches().includes(revised)) {
        throw new Error(
          `Approval did not revalidate the policy to revision ${revised}; fetches=${JSON.stringify(fixtureRef.policyFetches())}`,
        )
      }
      observed.push("policy revision changed while approval was pending; stale approval was refused")
      await shoot(`${id}-result`)
    } else if (unrestrictedProbe) {
      const shield = active.body.locator("button.prompt-status-button").first()
      const openShieldHint = async () => {
        const label = await waitForValue(
          async () => (await bounded(shield.getAttribute("aria-label").catch(() => ""), 500, "")) ?? "",
          (value) => value.trim().length > 0,
          10_000,
          "prompt shield label",
        )
        observed.push(`shield aria-label: ${label}`)
        if (await bounded(shield.isVisible().catch(() => false), 1_000, false)) {
          await shield.hover({ force: true, timeout: 5_000 }).catch(() => undefined)
        } else {
          await active.body.locator("button.prompt-more-button").first().click({ timeout: 5_000 }).catch(() => undefined)
        }
      }
      const revoked = fixtureRef.setPolicy({
        kind: "document",
        layers: [{ schema_version: 2, unrestricted_mode: "deny" }],
        maxAgeSeconds: 300,
      })
      active = await reloadPolicy({ page, browser, fixture: fixtureRef, revision: revoked, target })
      await openShieldHint()
      const restrictedText = await waitForValue(
        () => bodyText(active.body),
        (text) => /Your organization does not allow unrestricted mode\./i.test(text),
        8_000,
        "unrestricted-mode tooltip",
      )
      observed.push(`restricted: ${restrictedText.match(/Your organization does not allow unrestricted mode\./i)?.[0]}`)
      const restrictedShot = await shoot(`${id}-restricted`)
      if (restrictedShot) shots.push(restrictedShot)
      await active.body
        .evaluate((element) => {
          element.ownerDocument.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
        })
        .catch(() => undefined)
      const restored = fixtureRef.setPolicy({ kind: "document", maxAgeSeconds: 300 })
      active = await reloadPolicy({ page, browser, fixture: fixtureRef, revision: restored, target })
      await openShieldHint()
      const restoredText = await waitForValue(
        () => bodyText(active.body),
        (text) =>
          text.trim().length > 0 &&
          /Auto-approve is (enabled|disabled)\./i.test(text) &&
          !/Your organization does not allow unrestricted mode\./i.test(text),
        8_000,
        "auto-approve tooltip after reload",
      )
      if (/Your organization does not allow unrestricted mode\./i.test(restoredText)) {
        throw new Error("Unrestricted-mode restriction remained in the reopened tooltip after reload")
      }
      observed.push("restored: unrestricted-mode message cleared after reload")
      await shoot(`${id}-restored`)
    }
    return {
      id,
      title: scenario.title,
      group: "RELOAD",
      result: "passed",
      attribution: "n/a (reload refresh verification)",
      expected,
      screenshots: [...new Set(shots)],
      observed: observed.join("\n").slice(0, 2500),
      policyFetches: fixtureRef.policyFetches(),
    }
  } catch (error) {
    const shot = await shoot(`${id}-failed`)
    if (shot) shots.push(shot)
    if (aborted(runtime)) return notRun(id, scenario.title, "RELOAD", "n/a (reload refresh verification)")
    return {
      id,
      title: scenario.title,
      group: "RELOAD",
      result: "failed",
      attribution: "n/a (reload refresh verification)",
      expected,
      screenshots: [...new Set(shots)],
      observed: observed.join("\n").slice(0, 2500),
      error: error instanceof Error ? error.message : String(error),
      ...(fixture ? { policyFetches: fixture.policyFetches() } : {}),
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

export async function runReloadScenarios(cases: readonly ManifestReloadCase[], runtime: Runtime): Promise<CaseResult[]> {
  const results: CaseResult[] = []
  for (const scenario of cases) {
    if (aborted(runtime)) {
      results.push(notRun(scenario.id, scenario.title, "RELOAD", "n/a (reload refresh verification)"))
      continue
    }
    console.log(`[policy-e2e] ${scenario.id}: run`)
    results.push(await runReloadCase(scenario, runtime))
  }
  return results
}

