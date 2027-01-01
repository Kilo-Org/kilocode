import type { ModelStep, PolicyMode } from "@kilocode/kilo-e2e/managed-policy/fixture"
import {
  assertAbsent,
  assertPermissionPrompt,
  assertText,
  deliberateFailure,
  relevant,
} from "./assertions"
import { cleanupFixture, setupFixture } from "./fixture"
import {
  captureShotBestEffort,
  launchTui,
  reloadPolicy,
  screenBestEffort,
  submit,
  waitScreen,
  writeTuiLog,
  type Tui,
} from "./tmux"
import type { TuiCaseResult } from "./report"

export type DrillFixture = {
  stop: () => void
  env: Record<string, string>
  workspace: string
  setPolicy: (policy: PolicyMode) => number
  setScript: (script: ModelStep[]) => void
  resetCounters: () => void
  toolResults: () => string[]
  policyFetches: () => number[]
}

export type DrillRuntime = {
  setup?: (input: Parameters<typeof setupFixture>[0]) => Promise<{ root: string; fixture: DrillFixture }>
  cleanup?: (ctx: { root: string; fixture: { stop: () => void } } | undefined) => void
  launch?: (fx: DrillFixture) => Promise<Tui>
  reloadPolicy?: (tui: Tui, fx: DrillFixture, revision: number) => Promise<void>
  sleep?: (ms: number) => Promise<void>
  waitTimeout?: number
}

function recordCase(cases: TuiCaseResult[], item: TuiCaseResult) {
  cases.push(item)
  console.log(`[policy-drill] ${item.id}: ${item.result}${item.error ? ` — ${item.error.split("\n").at(0)}` : ""}`)
}

type RunKind = "allow" | "deny" | "ask"

function doc(input: { tools?: Record<string, unknown> } = {}): PolicyMode {
  return { kind: "document", layers: [{ schema_version: 2, ...(input.tools ? { tools: input.tools } : {}) }] }
}

function tools(value: Record<string, unknown>): PolicyMode {
  return doc({ tools: value })
}

function readStep(path: string): ModelStep {
  return { kind: "tool", tool: "read", args: { filePath: `$WS/${path}` } }
}

export async function runDrill(cases: TuiCaseResult[], runtime: DrillRuntime = {}) {
  const setup = runtime.setup ?? setupFixture
  const cleanup = runtime.cleanup ?? cleanupFixture
  const launch = runtime.launch ?? launchTui
  const reloadPolicyFn = runtime.reloadPolicy ?? reloadPolicy
  const sleep = runtime.sleep ?? ((ms: number) => Bun.sleep(ms))
  const waitTimeout = runtime.waitTimeout ?? 35000
  let ctx: { root: string; fixture: DrillFixture } | undefined
  let tui: Tui | undefined
  const titles: Record<string, string> = {
    "DRILL-ALLOW": "Policy allow lets the compiled CLI TUI read without prompting",
    "DRILL-DENY": "Policy deny blocks the read with the organization policy refusal",
    "DRILL-MANUAL-ASK": "Policy ask raises the manual Permission required / Allow once prompt",
    "DRILL-RELOAD": "Headless kilo2 reload switches the live policy from allow to deny",
    "DRILL-FAILING-ASSERTION": "Deliberately failing assertion is rejected by the harness",
  }
  const group = "DRL"
  try {
    ctx = await setup({ policy: tools({ read: "allow" }) })
    const fx = ctx.fixture
    tui = await launch(fx)

    const reload = async (policy: PolicyMode) => {
      fx.resetCounters()
      const revision = fx.setPolicy(policy)
      await reloadPolicyFn(tui!, fx, revision)
      await sleep(350)
    }

    const step = async (
      id: string,
      input: { kind: RunKind; policy: PolicyMode; steps?: ModelStep[]; finish?: string },
    ) => {
      const shots: string[] = []
      const observed: string[] = []
      const finishId = input.finish ?? id
      const steps = input.steps ?? [readStep("src/allowed.txt")]
      const prompt = `E2E ${id}: managed policy drill`
      try {
        await reload(input.policy)
        fx.setScript([...steps, { kind: "text", text: `Finished ${finishId}.` }])
        await submit(tui!, prompt)
        if (input.kind === "ask") {
          const prompted = await waitScreen(tui!, /Permission required/i, waitTimeout, `${id} manual approval prompt`, (text) =>
            relevant(text, prompt),
          )
          assertPermissionPrompt(prompted, id)
          observed.push(prompted.slice(0, 1400))
          shots.push(await tui!.click(`${id}-prompt`))
          tui!.enter()
          const finished = await waitScreen(
            tui!,
            new RegExp(`Finished ${finishId}\\.`),
            waitTimeout,
            `${id} completion after Allow once`,
            (text) => relevant(text, prompt),
          )
          const results = fx.toolResults().join("\n")
          observed.push(finished.slice(0, 1200))
          observed.push(`toolResults: ${results.slice(-400)}`)
          assertAbsent([finished, results].join("\n"), /blocked by your organization/i, id)
          assertText(results, /hello from allowed/, `${id} allowed read result`)
          shots.push(await tui!.click(`${id}-after`))
        } else {
          const finished = await waitScreen(
            tui!,
            new RegExp(`Finished ${finishId}\\.`),
            waitTimeout,
            `${id} completion`,
            (text) => relevant(text, prompt),
          )
          const results = fx.toolResults().join("\n")
          const evidence = [finished, results].join("\n")
          if (input.kind === "deny") {
            assertText(evidence, /blocked by your organization's policy/i, id)
            assertAbsent(results, /hello from allowed/, `${id} denied read result`)
          } else {
            assertAbsent(evidence, /blocked by your organization/i, id)
            assertText(results, /hello from allowed/, `${id} allowed read result`)
          }
          observed.push(finished.slice(0, 1100))
          observed.push(`toolResults: ${results.slice(-400)}`)
          shots.push(await tui!.click(id))
        }
        recordCase(cases, {
          id,
          title: titles[id] ?? id,
          group,
          result: "passed",
          attribution: input.kind === "allow" ? "none" : "org",
          expected: input.kind === "deny" ? "/blocked by your organization's policy/i" : `Finished ${finishId}.`,
          screenshots: shots,
          observed: observed.join("\n").slice(0, 2200),
          policyFetches: fx.policyFetches(),
          toolResults: fx.toolResults().slice(-2),
        })
      } catch (error) {
        const failedShot = await captureShotBestEffort(tui, `${id}-failed`)
        if (failedShot) shots.push(failedShot)
        const screen = screenBestEffort(tui)
        writeTuiLog(tui, `${id}-failed`, screen)
        recordCase(cases, {
          id,
          title: titles[id] ?? id,
          group,
          result: "failed",
          attribution: "org",
          screenshots: shots.filter(Boolean),
          observed: `${observed.join("\n")}\n${screen.slice(-1200)}`.slice(0, 2200),
          toolResults: fx.toolResults().slice(-2),
          error: error instanceof Error ? (error.stack ?? error.message) : String(error),
        })
        throw error
      }
    }

    await step("DRILL-ALLOW", { kind: "allow", policy: tools({ read: "allow" }) })
    await step("DRILL-DENY", { kind: "deny", policy: tools({ read: "deny" }) })
    await step("DRILL-MANUAL-ASK", { kind: "ask", policy: tools({ read: "ask" }) })
    {
      const id = "DRILL-RELOAD"
      const shots: string[] = []
      const observed: string[] = []
      try {
        await reload(tools({ read: "allow" }))
        const allowPrompt = `E2E ${id}: managed policy drill allow before reload`
        fx.setScript([readStep("src/allowed.txt"), { kind: "text", text: "Finished DRILL-RELOAD-ALLOW." }])
        await submit(tui, allowPrompt)
        const allowed = await waitScreen(
          tui,
          /Finished DRILL-RELOAD-ALLOW\./,
          waitTimeout,
          "DRILL-RELOAD allow completion",
          (text) => relevant(text, allowPrompt),
        )
        assertAbsent(allowed, /blocked by your organization/i, `${id} allow`)
        assertText(fx.toolResults().join("\n"), /hello from allowed/, `${id} allow read result`)
        observed.push(allowed.slice(0, 1000))
        shots.push(await tui.click(`${id}-allow`))
        await reload(tools({ read: "deny" }))
        const denyPrompt = `E2E ${id}: managed policy drill deny after reload`
        fx.setScript([readStep("src/allowed.txt"), { kind: "text", text: "Finished DRILL-RELOAD-DENY." }])
        await submit(tui, denyPrompt)
        const denied = await waitScreen(
          tui,
          /Finished DRILL-RELOAD-DENY\./,
          waitTimeout,
          "DRILL-RELOAD deny completion",
          (text) => relevant(text, denyPrompt),
        )
        const denyResults = fx.toolResults().join("\n")
        assertText([denied, denyResults].join("\n"), /blocked by your organization's policy/i, `${id} deny after reload`)
        assertAbsent(denyResults, /hello from allowed/, `${id} deny after reload result`)
        observed.push(denied.slice(0, 1000))
        observed.push(`toolResults: ${denyResults.slice(-400)}`)
        shots.push(await tui.click(`${id}-deny`))
        recordCase(cases, {
          id,
          title: titles[id],
          group,
          result: "passed",
          attribution: "org",
          expected: "allow then deny after headless kilo2 reload",
          screenshots: shots,
          observed: observed.join("\n").slice(0, 2200),
          policyFetches: fx.policyFetches(),
        })
      } catch (error) {
        const failedShot = await captureShotBestEffort(tui, `${id}-failed`)
        if (failedShot) shots.push(failedShot)
        const screen = screenBestEffort(tui)
        writeTuiLog(tui, `${id}-failed`, screen)
        recordCase(cases, {
          id,
          title: titles[id],
          group,
          result: "failed",
          attribution: "org",
          screenshots: shots.filter(Boolean),
          observed: observed.join("\n").slice(0, 2200),
          error: error instanceof Error ? (error.stack ?? error.message) : String(error),
        })
        throw error
      }
    }

    {
      const id = "DRILL-FAILING-ASSERTION"
      const shots: string[] = []
      const observed: string[] = []
      const prompt = `E2E ${id}: managed policy drill deliberate failure`
      try {
        await reload(tools({ read: "allow" }))
        fx.setScript([readStep("src/allowed.txt"), { kind: "text", text: `Finished ${id}.` }])
        await submit(tui, prompt)
        const finished = await waitScreen(
          tui,
          new RegExp(`Finished ${id}\\.`),
          waitTimeout,
          `${id} completion`,
          (text) => relevant(text, prompt),
        )
        assertText(finished, new RegExp(`Finished ${id}\\.`), id)
        const rejection = deliberateFailure(finished, /DELIBERATE-MISSING-MARKER-NEVER-PRESENT/, id)
        observed.push(finished.slice(0, 1200))
        observed.push(`deliberate assertion rejected as expected: ${rejection.split("\n").at(0)}`)
        shots.push(await tui.click(id))
        recordCase(cases, {
          id,
          title: titles[id],
          group,
          result: "passed",
          attribution: "harness",
          expected: "intentionally wrong assertion must fail",
          screenshots: shots,
          observed: observed.join("\n").slice(0, 2200),
          policyFetches: fx.policyFetches(),
        })
      } catch (error) {
        const failedShot = await captureShotBestEffort(tui, `${id}-failed`)
        if (failedShot) shots.push(failedShot)
        const screen = screenBestEffort(tui)
        writeTuiLog(tui, `${id}-failed`, screen)
        recordCase(cases, {
          id,
          title: titles[id],
          group,
          result: "failed",
          attribution: "harness",
          screenshots: shots.filter(Boolean),
          observed: observed.join("\n").slice(0, 2200),
          error: error instanceof Error ? (error.stack ?? error.message) : String(error),
        })
      }
    }
  } catch (error) {
    const known = new Set(cases.map((item) => item.id))
    for (const id of [
      "DRILL-ALLOW",
      "DRILL-DENY",
      "DRILL-MANUAL-ASK",
      "DRILL-RELOAD",
      "DRILL-FAILING-ASSERTION",
    ]) {
      if (known.has(id)) continue
      const failedShot = await captureShotBestEffort(tui, `${id}-failed`)
      recordCase(cases, {
        id,
        title: titles[id] ?? id,
        group,
        result: "failed",
        attribution: "harness",
        screenshots: failedShot ? [failedShot] : [],
        observed: "",
        error: `Drill aborted: ${error instanceof Error ? error.message : String(error)}`,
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
