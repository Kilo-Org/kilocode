import { existsSync } from "node:fs"
import { join } from "node:path"
import type { FixtureOptions } from "@kilocode/kilo-e2e/managed-policy/fixture"
import { sideEffect } from "@kilocode/kilo-e2e/managed-policy/fixture"
import {
  buildChatScenarios,
  type ChatScenario,
} from "@kilocode/kilo-e2e/managed-policy/scenarios"
import { escapeRegex, finishedPattern, relevant } from "./assertions"
import { cleanupFixture, setupFixture } from "./fixture"
import { clearPolicyCache } from "@kilocode/kilo-e2e/managed-policy/fixture"
import {
  launchTui,
  reloadPolicy,
  submit,
  waitFor,
  waitScreen,
  type Tui,
} from "./tmux"
import type { TuiCaseResult } from "./report"

const promptReady = /Fix a TODO in the codebase|What is the tech stack of this project\?|Fix broken tests|Ask anything|tab agents|ctrl\+p commands/i

function recordCase(cases: TuiCaseResult[], item: TuiCaseResult) {
  cases.push(item)
  console.log(`[policy-tui] ${item.id}: ${item.result}${item.error ? ` — ${item.error.split("\n").at(0)}` : ""}`)
}

export async function runChatGroup(input: {
  id: string
  options: FixtureOptions
  scenarios: ChatScenario[]
  cases: TuiCaseResult[]
}) {
  const { options, scenarios, cases } = input
  if (!scenarios.length) return
  let ctx: Awaited<ReturnType<typeof setupFixture>> | undefined
  let tui: Tui | undefined
  try {
    let fx
    try {
      ctx = await setupFixture({ options, policy: { kind: "document" } })
      fx = ctx.fixture
      clearPolicyCache(ctx.home)
      tui = await launchTui(fx)
    } catch (error) {
      const message = error instanceof Error ? (error.stack ?? error.message) : String(error)
      for (const meta of scenarios) {
        recordCase(cases, {
          id: meta.id,
          title: meta.title,
          group: meta.group,
          result: "failed",
          attribution: meta.expect.attribution,
          expected: meta.expect.match.source,
          screenshots: [],
          observed: "",
          error: `Session setup failed: ${message}`,
        })
      }
      return
    }

    const restart = async () => {
      await tui?.stop()
      tui = undefined
      tui = await launchTui(fx)
      await waitFor(
        () => tui!.screen(),
        (value) => promptReady.test(value),
        20000,
        "prompt ready after restart",
      )
    }

    const check = (scenario: ChatScenario, finalText: string) => {
      if (scenario.checks?.mcpCalls !== undefined && fx.mcpCalls().length !== scenario.checks.mcpCalls) {
        throw new Error(`Expected early mcp call count ${scenario.checks.mcpCalls}, saw ${fx.mcpCalls().length}`)
      }
      if (scenario.checks?.sideEffectAbsent && existsSync(join(fx.workspace, sideEffect))) {
        throw new Error("Denied shell command created side-effect marker")
      }
      if (scenario.checks?.fileExists) {
        const absent = scenario.checks.fileExists.filter((file) => !existsSync(join(fx.workspace, file)))
        if (absent.length) throw new Error(`Expected file(s) not created: ${absent.join(", ")}`)
      }
      if (scenario.checks?.absent && scenario.checks.absent.test(finalText)) {
        throw new Error(`Unexpected text ${scenario.checks.absent}`)
      }
      if (scenario.checks?.present && !scenario.checks.present.test(finalText)) {
        throw new Error(`Expected text ${scenario.checks.present} missing`)
      }
      if (scenario.checks?.toolResultPresent && !scenario.checks.toolResultPresent.test(fx.toolResults().join("\n"))) {
        throw new Error(`Expected tool result ${scenario.checks.toolResultPresent} missing`)
      }
    }

    const context = { base: fx.serverBase, catalogUrl: fx.mcpUrl("catalog"), otherUrl: fx.mcpUrl("other") }
    const real = buildChatScenarios(context)
    const byId = new Map(real.map((item) => [item.id, item]))

    for (const [index, meta] of scenarios.entries()) {
      const scenario = byId.get(meta.id)
      if (!scenario) {
        recordCase(cases, {
          id: meta.id,
          title: meta.title,
          group: meta.group,
          result: "failed",
          attribution: meta.expect.attribution,
          expected: meta.expect.match.source,
          screenshots: [],
          error: "Scenario missing from rebuilt catalog",
        })
        continue
      }
      const shots: string[] = []
      const observed: string[] = []
      const expected = scenario.expect.match.source
      const safeShoot = async (name: string) => {
        if (!tui) return
        const shot = tui.shot(name)
        if (shot) shots.push(shot)
      }
      try {
        fx.resetCounters()
        const revision = fx.setPolicy(scenario.policy)
        fx.setScript([...scenario.steps, { kind: "text", text: `Finished ${scenario.id}.` }])
        await reloadPolicy(tui!, fx, revision)
        await Bun.sleep(300)
        await waitFor(
          () => tui!.screen(),
          (value) => promptReady.test(value),
          15000,
          "prompt ready after reload",
        )
        const prompt = `E2E ${scenario.id}: ${scenario.prompt ?? scenario.title}`
        await submit(tui!, prompt)

        if (scenario.expect.kind === "prompt") {
          const before = await waitFor(
            () => relevant(tui!.screen(), prompt),
            (value) => scenario.expect.match.test(value) || /Allow once/i.test(value),
            30000,
            `${scenario.id} permission prompt`,
          )
          const promptText = relevant(tui!.screen(), prompt)
          if (!/Allow once/i.test(promptText)) {
            throw new Error(`Managed prompt did not offer Allow once; text:\n${promptText.slice(-1200)}`)
          }
          if (!scenario.expect.match.test(before)) {
            throw new Error(
              `Expected ${scenario.expect.match} in permission prompt; text:\n${promptText.slice(-1200)}`,
            )
          }
          if (scenario.expect.avoid && scenario.expect.avoid.test(before)) {
            throw new Error(`Unexpected ${scenario.expect.avoid} before approval; text:\n${before.slice(-1200)}`)
          }
          observed.push(before.slice(0, 1200))
          await safeShoot(scenario.id)
          tui!.enter()
          const after = await waitScreen(
            tui!,
            new RegExp(`Finished ${escapeRegex(scenario.id)}\\.`),
            40000,
            `${scenario.id} completion after Allow once`,
            (value) => relevant(value, prompt),
          )
          observed.push(after.slice(0, 1200))
          await safeShoot(`${scenario.id}-after`)
          check(scenario, after)
          recordCase(cases, {
            id: scenario.id,
            title: scenario.title,
            group: scenario.group,
            result: "passed",
            attribution: scenario.expect.attribution,
            expected,
            screenshots: shots,
            observed: observed.join("\n").slice(0, 2400),
            mcpCalls: fx.mcpCalls().length,
            toolResults: fx.toolResults().slice(-2),
            policyFetches: fx.policyFetches(),
          })
          continue
        }

        let missing = false
        const deadline = Date.now() + 40000
        let matched = false
        let text = ""
        while (Date.now() < deadline) {
          text = relevant(tui!.screen(), prompt)
          if (fx.missingTools().length > 0) {
            missing = true
            break
          }
          const results = fx.toolResults().join("\n")
          if (
            scenario.expect.match.test(text) ||
            scenario.expect.match.test(results) ||
            finishedPattern(scenario.id).test(text)
          ) {
            matched = true
            break
          }
          await Bun.sleep(120)
        }
        if (missing) {
          await Bun.sleep(250)
          const missingText = relevant(tui!.screen(), prompt)
          const notApplicable = scenario.notApplicableWhenMissing === true
          await safeShoot(`${scenario.id}-${notApplicable ? "not-applicable" : "missing-tool"}`)
          recordCase(cases, {
            id: scenario.id,
            title: scenario.title,
            group: scenario.group,
            result: notApplicable ? "not_applicable" : "unavailable",
            attribution: notApplicable ? "N/A — inert key, tool not advertised" : "N/A — tool not advertised to TUI",
            expected,
            screenshots: shots,
            observed: missingText.slice(0, 1600),
            missingTools: fx.missingTools(),
          })
          continue
        }
        if (!matched) {
          await safeShoot(`${scenario.id}-failed`)
          throw new Error(`Expected ${scenario.expect.match} did not appear; screen=${text.slice(-1200)}`)
        }
        const finalPattern = finishedPattern(scenario.id)
        let final = text
        try {
          final = await waitScreen(tui!, finalPattern, 30000, `${scenario.id} completion`, (value) =>
            relevant(value, prompt),
          )
        } catch {
          final = relevant(tui!.screen(), prompt)
        }
        const results = fx.toolResults().join("\n")
        const evidence = [final, results].join("\n")
        const visibleNow = scenario.expect.match.test(evidence)
        const finalText = final
        observed.push(finalText.slice(0, 1500))
        if (results) observed.push(`toolResults: ${results.slice(-500)}`)
        if (scenario.expect.kind === "error" && !visibleNow) {
          await safeShoot(`${scenario.id}-failed`)
          throw new Error(
            `Expected policy error was not observed in the TUI transcript or tool results; text:\n${evidence.slice(-1200)}`,
          )
        }
        if (!scenario.expect.match.test(evidence)) {
          await safeShoot(`${scenario.id}-failed`)
          throw new Error(
            `Expected ${scenario.expect.match} was not observed in the TUI transcript or tool results; text:\n${evidence.slice(-1200)}`,
          )
        }
        check(scenario, finalText)
        await safeShoot(scenario.id)
        recordCase(cases, {
          id: scenario.id,
          title: scenario.title,
          group: scenario.group,
          result: "passed",
          attribution: scenario.expect.attribution,
          expected,
          screenshots: shots,
          observed: observed.join("\n").slice(0, 2400),
          mcpCalls: fx.mcpCalls().length,
          toolResults: fx.toolResults().slice(-2),
          policyFetches: fx.policyFetches(),
        })
      } catch (error) {
        await safeShoot(`${scenario.id}-failed`)
        const screen = tui?.screen() ?? ""
        if (tui) tui.log(`${scenario.id}-failed`, screen)
        recordCase(cases, {
          id: scenario.id,
          title: scenario.title,
          group: scenario.group,
          result: "failed",
          attribution: scenario.expect.attribution,
          expected,
          screenshots: shots,
          observed: `${observed.join("\n")}\n${screen.slice(-1200)}`.slice(0, 2400),
          mcpCalls: fx.mcpCalls().length,
          missingTools: fx.missingTools(),
          error: error instanceof Error ? (error.stack ?? error.message) : String(error),
        })
        try {
          await restart()
        } catch (restartError) {
          const message =
            restartError instanceof Error ? (restartError.stack ?? restartError.message) : String(restartError)
          for (const rest of scenarios.slice(index + 1)) {
            recordCase(cases, {
              id: rest.id,
              title: rest.title,
              group: rest.group,
              result: "failed",
              attribution: rest.expect.attribution,
              expected: rest.expect.match.source,
              screenshots: [],
              observed: "",
              error: `TUI restart failed after ${scenario.id}: ${message}`,
            })
          }
          break
        }
      }
    }
  } finally {
    try {
      await tui?.stop()
    } catch {
      // TUI cleanup is best effort
    }
    cleanupFixture(ctx)
  }
}
