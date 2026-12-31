import { existsSync, readFileSync, rmSync } from "node:fs"
import type { ModelStep, PolicyMode } from "@kilocode/kilo-e2e/managed-policy/fixture"
import type { UiScenario } from "@kilocode/kilo-e2e/managed-policy/scenarios"
import { hasDollar, footer } from "./assertions"
import { cleanupFixture, setupFixture } from "./fixture"
import {
  captureShotBestEffort,
  closeDialog,
  enterCommand,
  launchTui,
  openSlashFull,
  reloadPolicy,
  screenBestEffort,
  submit,
  waitFor,
  waitScreen,
  writeTuiLog,
  type Tui,
} from "./tmux"
import type { TuiCaseResult } from "./report"

export type UiFixture = {
  stop: () => void
  env: Record<string, string>
  workspace: string
  browserLog: string
  setScript: (script: ModelStep[]) => void
  setPolicy: (policy: PolicyMode) => number
  authorizeBrowser: (url: string, outcome: "approve" | "deny") => string
  policyFetches: () => number[]
}

export type UiRuntime = {
  setup?: (input: Parameters<typeof setupFixture>[0]) => Promise<{ root: string; fixture: UiFixture }>
  cleanup?: (ctx: { root: string; fixture: { stop: () => void } } | undefined) => void
  launch?: (fx: UiFixture) => Promise<Tui>
  reloadPolicy?: (tui: Tui, fx: UiFixture, revision: number) => Promise<void>
  waitTimeout?: number
}

class NotApplicable extends Error {}

function assertAbsent(scenario: UiScenario, text: string, label: string) {
  if (scenario.expect.absent && scenario.expect.absent.test(text)) {
    throw new Error(`Unexpected ${scenario.expect.absent} in ${label}; text:\n${text.slice(-1200)}`)
  }
}

function recordCase(cases: TuiCaseResult[], item: TuiCaseResult) {
  cases.push(item)
  console.log(`[policy-tui] ${item.id}: ${item.result}${item.error ? ` — ${item.error.split("\n").at(0)}` : ""}`)
}

export async function runUiCase(scenario: UiScenario, cases: TuiCaseResult[], runtime: UiRuntime = {}) {
  const setup = runtime.setup ?? setupFixture
  const cleanup = runtime.cleanup ?? cleanupFixture
  const launch = runtime.launch ?? launchTui
  const reload = runtime.reloadPolicy ?? reloadPolicy
  const waitTimeout = runtime.waitTimeout ?? 10000
  let ctx: { root: string; fixture: UiFixture } | undefined
  let tui: Tui | undefined
  const shots: string[] = []
  const observed: string[] = []
  const shoot = async (name: string) => {
    if (!tui) return
    shots.push(await tui.click(name))
  }
  const safeShoot = async (name: string) => {
    const shot = await captureShotBestEffort(tui, name)
    if (shot) shots.push(shot)
  }
  const expected = JSON.stringify({
    action: scenario.action,
    text: scenario.expect.text?.source,
    absent: scenario.expect.absent?.source,
    errorCard: scenario.expect.errorCard?.source,
    textAfter: scenario.expect.textAfter?.source,
    absentAfter: scenario.expect.absentAfter?.source,
    tooltip: scenario.expect.tooltip?.source,
    cost: scenario.expect.cost,
    orgSwitch: scenario.orgSwitch,
  })
  try {
    ctx = await setup({
      options: scenario.fixture,
      profile: scenario.profile,
      policy: { kind: "document" },
      loginOnly: scenario.loginOnly,
    })
    const fx = ctx.fixture
    fx.setScript([{ kind: "text", text: `Finished ${scenario.id}.`, usage: { input: 2_000_000, output: 1_500_000 } }])
    fx.setPolicy(scenario.policy)
    tui = await launch(fx)

    if (scenario.action === "providers") {
      const text = await openSlashFull(tui, "/connect", /Connect an integration|Connect a provider|Kilo Gateway/i, "Connect provider dialog")
      observed.push(text.slice(0, 1400))
      if (scenario.expect.text && !scenario.expect.text.test(text)) {
        throw new Error(`Expected ${scenario.expect.text} in TUI provider dialog; text:\n${text.slice(-1200)}`)
      }
      assertAbsent(scenario, text, "TUI provider dialog")
      await shoot(scenario.id)
      await closeDialog(tui)
    } else if (scenario.action === "autoApproveSettings") {
      const text = await openSlashFull(tui, "/settings", /Settings/i, "Settings dialog")
      observed.push(text.slice(0, 1400))
      if (scenario.expect.text && !scenario.expect.text.test(text)) {
        throw new Error(`Expected ${scenario.expect.text} in TUI Settings dialog; text:\n${text.slice(-1200)}`)
      }
      assertAbsent(scenario, text, "TUI Settings dialog")
      await shoot(scenario.id)
      await closeDialog(tui)
    } else if (scenario.action === "about") {
      const text = await openSlashFull(tui, "/about", /About Kilo CLI/i, "About dialog")
      observed.push(text.slice(0, 1400))
      await shoot(scenario.id)
      await closeDialog(tui)
      assertAbsent(scenario, text, "TUI About dialog")
      if (scenario.expect.text && !scenario.expect.text.test(text)) {
        throw new NotApplicable("TUI About dialog has no telemetry toggle; Core telemetry gate is not observable")
      }
    } else if (scenario.action === "shield") {
      await enterCommand(tui, "/auto-approve")
      const tooltip = scenario.expect.tooltip
      const text = await waitFor(
        () => tui!.screen(),
        tooltip
          ? (value) => tooltip.test(value)
          : (value) => /Auto-approve|manual approvals|unavailable|unrestricted|not allow/i.test(value),
        waitTimeout,
        "auto-approve policy surface",
      )
      observed.push(text.slice(0, 1400))
      if (tooltip && !tooltip.test(text)) {
        throw new Error(`Expected ${tooltip} in TUI auto-approve surface; text:\n${text.slice(-1200)}`)
      }
      assertAbsent(scenario, text, "TUI auto-approve surface")
      await shoot(scenario.id)
      await closeDialog(tui)
    } else if (scenario.action === "profile") {
      await openSlashFull(tui, "/profile", /Kilo Gateway Profile/i, "profile dialog")
      const profileText = await waitFor(
        () => tui!.screen(),
        (value) => /Team:/i.test(value),
        10000,
        "profile dialog content",
      )
      observed.push(profileText.slice(0, 1600))
      if (scenario.expect.text && !scenario.expect.text.test(profileText)) {
        throw new Error(`Expected ${scenario.expect.text} in TUI profile dialog; text:\n${profileText.slice(-1400)}`)
      }
      assertAbsent(scenario, profileText, "TUI profile dialog")
      await shoot(scenario.id)
      await closeDialog(tui)
    } else if (scenario.action === "org-switch") {
      const teams = await openSlashFull(tui, "/teams", /Select Team|Select Account/i, "team selector")
      observed.push(teams.slice(0, 900))
      rmSync(fx.browserLog, { force: true })
      tui.send("Managed Policy Second Org")
      await Bun.sleep(300)
      tui.enter()
      const browserUrl = await waitFor(
        () => (existsSync(fx.browserLog) ? readFileSync(fx.browserLog, "utf8").trim() : ""),
        (value) => value.length > 0,
        15000,
        "organization switch browser URL",
      )
      const challenge = await waitFor(
        () => tui!.screen(),
        (value) => /browser|organization|organization change/i.test(value),
        15000,
        "organization switch challenge",
      )
      observed.push(`challenge: ${challenge.slice(0, 1200)}`)
      if (scenario.expect.text && !scenario.expect.text.test(challenge)) {
        throw new Error(`Expected ${scenario.expect.text} in org switch challenge; text:\n${challenge.slice(-1400)}`)
      }
      await shoot(`${scenario.id}-challenge`)
      if (scenario.orgSwitch === "cancel") {
        tui.escape()
        await Bun.sleep(400)
        const afterCancel = tui.screen()
        if (scenario.expect.absentAfter && scenario.expect.absentAfter.test(afterCancel)) {
          throw new Error(`Challenge remained visible after cancel; text:\n${afterCancel.slice(-1200)}`)
        }
        await openSlashFull(tui, "/profile", /Kilo Gateway Profile/i, "profile after cancel")
        const profile = await waitFor(() => tui!.screen(), (value) => /Team:/i.test(value), 10000, "profile after cancel")
        observed.push(profile.slice(0, 1000))
        if (scenario.expect.textAfter && !scenario.expect.textAfter.test(profile)) {
          throw new Error(`Expected ${scenario.expect.textAfter} after cancel; text:\n${profile.slice(-1200)}`)
        }
        await shoot(`${scenario.id}-result`)
        await closeDialog(tui)
      } else {
        const callback = fx.authorizeBrowser(browserUrl, scenario.orgSwitch ?? "approve")
        const response = await fetch(callback, { signal: AbortSignal.timeout(15000) })
        if (!response.ok) throw new Error(`Organization callback returned HTTP ${response.status}`)
        if (scenario.orgSwitch === "deny") {
          const result = await waitFor(
            () => tui!.toast(),
            (value) => /not approved|denied|Failed to switch team|policy change/i.test(value),
            15000,
            "organization switch denial",
          )
          observed.push(result.slice(0, 1000))
          if (scenario.expect.textAfter && !scenario.expect.textAfter.test(result)) {
            throw new Error(`Expected ${scenario.expect.textAfter} after deny; text:\n${result.slice(-1200)}`)
          }
          await shoot(`${scenario.id}-result`)
          await openSlashFull(tui, "/profile", /Kilo Gateway Profile/i, "profile after deny")
          const profile = await waitFor(() => tui!.screen(), (value) => /Team:/i.test(value), 10000, "profile after deny")
          observed.push(profile.slice(0, 1000))
          if (!/Managed Policy E2E/i.test(profile)) {
            throw new Error(`Expected the current organization to remain after deny; text:\n${profile.slice(-1200)}`)
          }
          await closeDialog(tui)
        } else {
          const result = await waitFor(
            () => tui!.toast(),
            (value) => /Switched to:|Managed Policy Second Org/i.test(value),
            15000,
            "organization switch success",
          )
          observed.push(result.slice(0, 1000))
          await shoot(`${scenario.id}-result`)
          await openSlashFull(tui, "/profile", /Kilo Gateway Profile/i, "profile after switch")
          const profile = await waitFor(() => tui!.screen(), (value) => /Team:/i.test(value), 10000, "profile after switch")
          observed.push(profile.slice(0, 1000))
          if (scenario.expect.textAfter && !scenario.expect.textAfter.test(profile)) {
            throw new Error(`Expected ${scenario.expect.textAfter} after switch; text:\n${profile.slice(-1200)}`)
          }
          await shoot(`${scenario.id}-profile`)
          await closeDialog(tui)
        }
      }
    } else if (scenario.action === "turn") {
      const prompt = `E2E ${scenario.id}: ${scenario.prompt ?? "Policy probe"}`
      await submit(tui, prompt)
      if (scenario.expect.errorCard) {
        const pattern = scenario.expect.errorCard
        const text = await waitScreen(tui, pattern, 30000, "policy error card")
        observed.push(text.slice(0, 1400))
        if (scenario.expect.text && !scenario.expect.text.test(text)) {
          throw new Error(`Expected ${scenario.expect.text} in policy error card; text:\n${text.slice(-1200)}`)
        }
        assertAbsent(scenario, text, "policy error card")
        await shoot(scenario.id)
        if (scenario.resolvePolicy) {
          const revision = fx.setPolicy(scenario.resolvePolicy)
          await reload(tui, fx, revision)
          await waitFor(
            () => tui!.screen(),
            (value) => !pattern.test(value),
            20000,
            "policy error card to clear after reload",
          )
          observed.push("error card cleared after policy resolved and reload")
          await shoot(`${scenario.id}-resolved`)
          const followUp = `E2E ${scenario.id}: recovery probe`
          await submit(tui, followUp)
          const final = await waitScreen(
            tui,
            scenario.expect.textAfter ?? new RegExp(`Finished ${scenario.id}\\.`),
            30000,
            "policy recovery follow-up",
          )
          observed.push(final.slice(0, 1400))
          if (scenario.expect.errorCard.test(final)) {
            throw new Error(`Policy error card remained after recovery; text:\n${final.slice(-1200)}`)
          }
          assertAbsent(scenario, final, "policy recovery transcript")
          await safeShoot(`${scenario.id}-after`)
        }
      } else {
        const final = await waitScreen(
          tui,
          scenario.expect.text ?? new RegExp(`Finished ${scenario.id}\\.`),
          30000,
          "turn completion",
        )
        observed.push(final.slice(0, 1400))
        if (scenario.expect.text && !scenario.expect.text.test(final)) {
          throw new Error(`Expected ${scenario.expect.text} after prompt; text:\n${final.slice(-1200)}`)
        }
        assertAbsent(scenario, final, "TUI turn transcript")
        if (scenario.expect.cost) {
          const visible = scenario.expect.cost === "visible"
          const line = await waitFor(
            () => footer(tui!.raw()),
            (value) => /3500%/.test(value) && hasDollar(value) === visible,
            15000,
            `session cost ${scenario.expect.cost} in TUI footer`,
          )
          observed.push(`footer: ${line.replaceAll("\n", " | ")}`)
        }
        await shoot(scenario.id)
      }
    } else {
      throw new Error(`Unsupported UI action: ${scenario.action}`)
    }

    recordCase(cases, {
      id: scenario.id,
      title: scenario.title,
      group: "CFG",
      result: "passed",
      attribution: scenario.attribution,
      expected,
      screenshots: shots,
      observed: observed.join("\n").slice(0, 2600),
    })
  } catch (error) {
    if (error instanceof NotApplicable) {
      recordCase(cases, {
        id: scenario.id,
        title: scenario.title,
        group: "CFG",
        result: "not_applicable",
        attribution: "N/A — no TUI settings surface",
        expected,
        screenshots: shots,
        observed: `${observed.join("\n")}\n${error.message}`.slice(0, 2600),
      })
    } else {
      await safeShoot(`${scenario.id}-failed`)
      const screen = screenBestEffort(tui)
      writeTuiLog(tui, `${scenario.id}-failed`, screen)
      recordCase(cases, {
        id: scenario.id,
        title: scenario.title,
        group: "CFG",
        result: "failed",
        attribution: scenario.attribution,
        expected,
        screenshots: shots,
        observed: `${observed.join("\n")}\n${screen.slice(-1200)}`.slice(0, 2600),
        error: error instanceof Error ? (error.stack ?? error.message) : String(error),
      })
    }
  } finally {
    try {
      await tui?.stop()
    } catch {
      // TUI cleanup is best effort
    }
    cleanup(ctx)
  }
}
