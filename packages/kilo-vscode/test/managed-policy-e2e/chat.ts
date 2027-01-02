import { existsSync } from "node:fs"
import { createHash } from "node:crypto"
import { join } from "node:path"
import type { Browser, Page } from "playwright-core"
import {
  clearPolicyCache,
  prepareWorkspace,
  sideEffect,
  startManagedPolicyFixture,
  type FixtureOptions,
  type ManagedPolicyFixture,
} from "@kilocode/kilo-e2e/managed-policy/fixture"
import {
  manifestRegExp,
  v2CaseSupport,
  v2FixtureOptionsForCase,
  type ManifestChatCase,
} from "@kilocode/kilo-e2e/managed-policy"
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
  launch,
  notRun,
  openKilo,
  portForTest,
  prepareRoot,
  reloadServer,
  screenshotter,
  sendPrompt,
  stopped,
  waitForConnectedPrompt,
  waitForIdle,
  waitForModel,
  waitForText,
  workbench,
  type Runtime,
} from "./helpers"
import type { CaseResult } from "./report"

type ChatTarget = Awaited<ReturnType<typeof chat>>
type ChatGroup = { key: string; session?: string; options: FixtureOptions; cases: ManifestChatCase[] }

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue)
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, sortValue(item)]),
    )
  }
  return value
}

function stableKey(value: FixtureOptions): string {
  return JSON.stringify(sortValue(value))
}

function groupChatCases(cases: readonly ManifestChatCase[]): ChatGroup[] {
  const groups = new Map<string, ChatGroup>()
  for (const row of cases) {
    if (v2CaseSupport(row.id).status === "not_applicable") continue
    const session = row.session ?? undefined
    const options = v2FixtureOptionsForCase(row.id, session)
    const key = `${session ?? "default"}|${stableKey(options)}`
    const existing = groups.get(key)
    if (existing) {
      existing.cases.push(row)
      continue
    }
    groups.set(key, { key, session, options, cases: [row] })
  }
  return [...groups.values()]
}

function initialize(workspace: string, root: string) {
  prepareWorkspace(workspace, root)
  Bun.spawnSync(["git", "init", "-q", workspace], { stdout: "ignore", stderr: "ignore" })
  Bun.spawnSync(["git", "add", "-A"], { cwd: workspace, stdout: "ignore", stderr: "ignore" })
  Bun.spawnSync(
    ["git", "-c", "user.name=Kilo E2E", "-c", "user.email=e2e@example.invalid", "commit", "-qm", "initial"],
    { cwd: workspace, stdout: "ignore", stderr: "ignore" },
  )
}

async function refreshPolicy(input: {
  page: Page
  browser: Browser
  fixture: ManagedPolicyFixture
  revision: number
}) {
  const deadline = Date.now() + 40_000
  while (Date.now() < deadline) {
    if (stopped()) throw new Error("Interrupted")
    await reloadServer(input.page)
    const remaining = Math.max(1_000, deadline - Date.now())
    const target = await chat(input.browser, Math.min(25_000, remaining))
    await openKilo(input.page)
    await completeOnboarding(target.body)
    await waitForConnectedPrompt(target.prompt)
    await waitForModel(target.body).catch(() => undefined)
    if (input.fixture.policyFetches().includes(input.revision)) return target
    await Bun.sleep(400)
  }
  throw new Error(`Policy revision ${input.revision} was not fetched by the packaged Core after reload`)
}

function chatGroupSlug(group: ChatGroup): string {
  const digest = createHash("sha256").update(group.key).digest("hex").slice(0, 8)
  return `${(group.session ?? "default").replace(/[^A-Za-z0-9_.-]/g, "-")}-${digest}`
}

async function runChatGroup(group: ChatGroup, runtime: Runtime): Promise<CaseResult[]> {
  const results: CaseResult[] = []
  const slug = chatGroupSlug(group)
  const logName = `chat-matrix-${slug}.log`
  const copiedLogs = `chat-matrix-vscode-logs-${slug}`
  const { root, home, workspace, userData } = await prepareRoot(`kmp-vscode-chat-${group.session ?? "default"}-`)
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
    const fixtureRef = startManagedPolicyFixture({ home, workspace, options: group.options })
    fixture = fixtureRef
    fixture.setPolicy({ kind: "document" })
    fixture.setScript([{ kind: "text", text: "Ready." }])
    const debug = await portForTest()
    await enroll(runtime.cli, fixtureRef, workspace, runtime.signal)
    loggedIn = true
    clearPolicyCache(home)
    const sessionEnv: Record<string, string> =
      group.options.mcpCodeMode || group.session === "code-mode"
        ? { KILO_EXPERIMENTAL_CODE_MODE: "1" }
        : group.session === "custom-tools"
          ? { KILO_DISABLE_PROJECT_CONFIG: "0", KILO_PURE: "0" }
          : {}
    const launched = launch(runtime, {
      workspace,
      userData,
      debug,
      env: { ...fixtureRef.env, ...sessionEnv },
    })
    editor = launched.editor
    stdout = launched.stdout
    stderr = launched.stderr
    cancelOutput = launched.cancelOutput
    detach = bindAbort(runtime, editor, () => browser)
    browser = await connect(debug, {
      launched,
      log: join(runtime.artifactDir, logName),
      signal: runtime.signal,
    })
    const page = await workbench(browser)
    capture = page
    let target: ChatTarget | undefined
    let lastError: unknown
    for (let attempt = 0; attempt < 3 && !target; attempt += 1) {
      await openKilo(page)
      try {
        target = await chat(browser)
      } catch (error) {
        lastError = error
        await openKilo(page)
        await Bun.sleep(500)
      }
    }
    if (!target) throw lastError
    await completeOnboarding(target.body)
    await waitForConnectedPrompt(target.prompt)
    await waitForModel(target.body)

    for (const row of group.cases) {
      if (aborted(runtime)) {
        results.push(notRun(row.id, row.title, row.group))
        continue
      }
      console.log(`[policy-e2e] chat ${row.id}: run`)
      const expect = manifestRegExp(row.expect.match)
      const avoid = row.expect.avoid ? manifestRegExp(row.expect.avoid) : undefined
      const shots: string[] = []
      let result: CaseResult
      try {
        fixtureRef.resetCounters()
        const revision = fixtureRef.setPolicy(row.policy)
        fixtureRef.setScript([...row.steps, { kind: "text", text: `Finished ${row.id}.` }])
        const active = await refreshPolicy({ page, browser, fixture: fixtureRef, revision })
        target = active
        const prompt = `E2E ${row.id}: ${row.prompt ?? row.title}`
        await sendPrompt(active.prompt, active.body, prompt)
        if (row.expect.kind === "prompt") {
          result = await runPromptCase({
            row,
            expect,
            avoid,
            prompt,
            target: active,
            fixture: fixtureRef,
            shoot,
            shots,
            runtime,
          })
        } else {
          result = await runTurnCase({
            row,
            expect,
            prompt,
            target: active,
            fixture: fixtureRef,
            shoot,
            shots,
            runtime,
          })
        }
        if (result.result === "passed") {
          await applyChecks(result, row, fixtureRef, workspace)
        }
      } catch (error) {
        const shot = await shoot(`${row.id}-failed`)
        if (shot) shots.push(shot)
        const interrupted = aborted(runtime)
        result = {
          id: row.id,
          title: row.title,
          group: row.group,
          result: interrupted ? "not_run" : "failed",
          attribution: row.expect.attribution,
          expected: row.expect.match.source,
          screenshots: shots,
          observed: interrupted ? "Interrupted before completion" : (await bodyText(target.body)).slice(-1200),
          mcpCalls: fixtureRef.mcpCalls().length,
          missingTools: fixtureRef.missingTools(),
          error: interrupted
            ? "Interrupted before completion"
            : error instanceof Error
              ? error.message
              : String(error),
        }
        if (!interrupted) {
          await clickButton(target.body, "^Deny$")
          await Bun.sleep(200)
          await clickButton(target.body, "^Reject$")
        }
      }
      result.toolResults ??= fixtureRef.toolResults().slice(-2)
      result.policyFetches ??= fixtureRef.policyFetches()
      result.screenshots = [...new Set(result.screenshots)]
      results.push(result)
    }
    return results
  } catch (error) {
    if (capture && !aborted(runtime)) {
      const file = join(runtime.artifactDir, `chat-${slug}-setup-failed.png`)
      await capture.screenshot({ path: file, animations: "disabled" }).catch(() => undefined)
      if (existsSync(file)) runtime.screenshots?.push(`chat-${slug}-setup-failed.png`)
    }
    throw error
  } finally {
    detach?.()
    runtime.logs?.push(logName)
    await cleanup({
      cli: runtime.cli,
      failures: runtime.cleanupFailures,
      editor,
      browser,
      stdout,
      stderr,
      cancelOutput,
      log: join(runtime.artifactDir, logName),
      copyLogsFrom: join(root, "user-data", "logs"),
      copyLogsTo: join(runtime.artifactDir, copiedLogs),
      fixture,
      workspace,
      root,
      loggedIn,
    })
  }
}

async function runPromptCase(input: {
  row: ManifestChatCase
  expect: RegExp
  avoid?: RegExp
  prompt: string
  target: ChatTarget
  fixture: ManagedPolicyFixture
  shoot: (name: string) => Promise<string | undefined>
  shots: string[]
  runtime: Runtime
}): Promise<CaseResult> {
  const { row, expect, avoid, prompt, target, fixture, shoot, shots, runtime } = input
  let after = ""
  const deadline = Date.now() + 30_000
  let clicked = false
  while (Date.now() < deadline) {
    const full = await bodyText(target.body)
    const index = full.lastIndexOf(prompt)
    after = index >= 0 ? full.slice(index) : full
    if (expect.test(after)) {
      if (avoid && avoid.test(after)) {
        throw new Error(`Unexpected text ${avoid} before approval; text:\n${after.slice(-1000)}`)
      }
      const hasAllow = await bounded(
        target.body.evaluate((element) =>
          [...element.querySelectorAll("button")].some((button) => /allow once/i.test(button.textContent ?? "")),
        ),
        800,
        false,
      )
      if (hasAllow) {
        const shot = await shoot(row.id)
        if (shot) shots.push(shot)
        clicked = await clickButton(target.body, "^Allow once$")
        if (!clicked) throw new Error("Allow once button was not clickable")
        break
      }
    }
    await Bun.sleep(200)
  }
  if (!clicked) {
    const shot = await shoot(`${row.id}-no-prompt`)
    if (shot) shots.push(shot)
    throw new Error(`Permission prompt did not appear; latest text:\n${after.slice(-1200)}`)
  }
  const afterText = await waitForText(target.body, new RegExp(`Finished ${row.id}\\.`), 40_000, prompt)
  await waitForIdle(target.body).catch(() => undefined)
  const afterShot = await shoot(`${row.id}-after`)
  if (afterShot) shots.push(afterShot)
  if (aborted(runtime)) return notRun(row.id, row.title, row.group, row.expect.attribution)
  return {
    id: row.id,
    title: row.title,
    group: row.group,
    result: "passed",
    attribution: row.expect.attribution,
    expected: expect.source,
    screenshots: shots,
    observed: afterText.slice(-1000),
    mcpCalls: fixture.mcpCalls().length,
  }
}

async function runTurnCase(input: {
  row: ManifestChatCase
  expect: RegExp
  prompt: string
  target: ChatTarget
  fixture: ManagedPolicyFixture
  shoot: (name: string) => Promise<string | undefined>
  shots: string[]
  runtime: Runtime
}): Promise<CaseResult> {
  const { row, expect, prompt, target, fixture, shoot, shots, runtime } = input
  const deadline = Date.now() + 35_000
  let after = ""
  let matched = false
  let visible = false
  let missing = false
  while (Date.now() < deadline) {
    const full = await bodyText(target.body)
    const index = full.lastIndexOf(prompt)
    after = index >= 0 ? full.slice(index) : full
    if (after.includes("[E2E_NOT_AVAILABLE:")) {
      missing = true
      break
    }
    visible = expect.test(after)
    if (visible || expect.test(fixture.toolResults().join("\n"))) {
      matched = true
      break
    }
    await Bun.sleep(200)
  }
  if (missing) {
    const notApplicable = row.notApplicableWhenMissing === true
    const shot = await shoot(notApplicable ? `${row.id}-not-applicable` : `${row.id}-missing-tool`)
    if (shot) shots.push(shot)
    return {
      id: row.id,
      title: row.title,
      group: row.group,
      result: notApplicable ? "not_applicable" : "blocked",
      attribution: notApplicable ? "Not applicable — no built-in tool consumer" : row.expect.attribution,
      expected: expect.source,
      screenshots: shots,
      observed: after.slice(0, 800),
      missingTools: fixture.missingTools(),
      ...(notApplicable ? {} : { error: "Requested tool is not available in this session" }),
    }
  }
  if (!matched) {
    const shot = await shoot(`${row.id}-failed`)
    if (shot) shots.push(shot)
    const stoppedNow = aborted(runtime)
    return {
      id: row.id,
      title: row.title,
      group: row.group,
      result: stoppedNow ? "not_run" : "failed",
      attribution: row.expect.attribution,
      expected: expect.source,
      screenshots: shots,
      observed: after.slice(-1200),
      missingTools: fixture.missingTools(),
      error: stoppedNow ? "Interrupted before completion" : `Expected ${expect} did not appear`,
    }
  }
  await waitForText(target.body, new RegExp(`Finished ${row.id}\\.`), 25_000, prompt).catch(() => undefined)
  await waitForIdle(target.body).catch(() => undefined)
  const finalFull = await bodyText(target.body)
  const finalIndex = finalFull.lastIndexOf(prompt)
  const finalAfter = finalIndex >= 0 ? finalFull.slice(finalIndex) : finalFull
  const visibleNow = expect.test(finalAfter)
  const shot = await shoot(row.id)
  if (shot) shots.push(shot)
  if (aborted(runtime)) return notRun(row.id, row.title, row.group, row.expect.attribution)
  return {
    id: row.id,
    title: row.title,
    group: row.group,
    result: "passed",
    attribution: row.expect.attribution,
    expected: expect.source,
    screenshots: shots,
    observed: finalAfter.slice(-1200),
    mcpCalls: fixture.mcpCalls().length,
    renderGap: row.expect.kind === "error" ? !visibleNow : false,
  }
}

async function applyChecks(
  result: CaseResult,
  row: ManifestChatCase,
  fixture: ManagedPolicyFixture,
  workspace: string,
) {
  if (result.result === "passed" && result.renderGap) {
    result.result = "failed"
    result.error = "Expected policy error was not rendered in the VS Code transcript"
  }
  const checks = row.checks
  if (!checks) return
  if (checks.mcpCalls !== undefined && result.mcpCalls !== checks.mcpCalls) {
    result.result = "failed"
    result.error = `Expected early mcp call count ${checks.mcpCalls}, saw ${result.mcpCalls}`
  }
  if (checks.sideEffectAbsent && existsSync(join(workspace, sideEffect))) {
    result.result = "failed"
    result.error = "Denied shell command created side-effect marker"
  }
  if (checks.fileExists) {
    const absent = checks.fileExists.filter((file) => !existsSync(join(workspace, file)))
    if (absent.length) {
      result.result = "failed"
      result.error = `Expected file(s) not created: ${absent.join(", ")}`
    }
  }
  const text = result.observed ?? ""
  if (checks.absent && manifestRegExp(checks.absent).test(text)) {
    result.result = "failed"
    result.error = `Unexpected text ${manifestRegExp(checks.absent)}`
  }
  if (checks.present && !manifestRegExp(checks.present).test(text)) {
    result.result = "failed"
    result.error = `Expected text ${manifestRegExp(checks.present)} missing`
  }
  if (
    checks.toolResultPresent &&
    !manifestRegExp(checks.toolResultPresent).test(fixture.toolResults().join("\n"))
  ) {
    result.result = "failed"
    result.error = `Expected tool result ${manifestRegExp(checks.toolResultPresent)} missing`
  }
}

export async function runChatScenarios(cases: readonly ManifestChatCase[], runtime: Runtime): Promise<CaseResult[]> {
  if (!cases.length) return []
  const results: CaseResult[] = []
  for (const group of groupChatCases(cases)) {
    if (aborted(runtime)) {
      results.push(...group.cases.map((row) => notRun(row.id, row.title, row.group)))
      continue
    }
    const groupResults = await runChatGroup(group, runtime)
    results.push(...groupResults)
  }
  return results
}
