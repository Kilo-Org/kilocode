import { describe, expect, test } from "bun:test"
import { runDrill, type DrillRuntime } from "../script/managed-policy/drill"
import type { TuiCaseResult } from "../script/managed-policy/report"
import { FakeFixture, FakeTui, promptId } from "./managed-policy-tui-harness"

function runtime(
  fx: FakeFixture,
  tui: FakeTui | undefined,
  calls: string[],
  overrides: Partial<DrillRuntime> = {},
): DrillRuntime {
  return {
    setup: async () => {
      calls.push("setup")
      return { root: "/tmp/fake-root", fixture: fx }
    },
    cleanup: (ctx) => {
      calls.push("cleanup")
      ctx?.fixture.stop()
    },
    launch: async () => {
      calls.push("launch")
      if (!tui) throw new Error("launch unavailable")
      return tui
    },
    reloadPolicy: async (_tui, _fx, revision) => {
      calls.push(`reload:${revision}`)
      fx.fetches.push(revision)
    },
    sleep: async () => {},
    waitTimeout: 500,
    ...overrides,
  }
}

describe("CLI/TUI drill runner", () => {
  test("qualifies allow, deny, manual ask, reload, and deliberate assertion rejection", async () => {
    const fx = new FakeFixture()
    const calls: string[] = []
    let pendingAsk = false
    let justSubmitted = false
    const tui = new FakeTui({
      onSend(instance, text) {
        const id = promptId(text)
        justSubmitted = true
        if (id === "DRILL-MANUAL-ASK") {
          pendingAsk = true
          instance.screenText = `${text} Permission required Allow once`
          return
        }
        if (id === "DRILL-RELOAD") {
          const finish = text.includes("before reload") ? "DRILL-RELOAD-ALLOW" : "DRILL-RELOAD-DENY"
          instance.screenText = `${text} Finished ${finish}.`
          return
        }
        instance.screenText = `${text} Finished ${id}.`
      },
      onEnter(instance) {
        if (justSubmitted) {
          justSubmitted = false
          return
        }
        if (!pendingAsk) return
        pendingAsk = false
        instance.screenText = "Finished DRILL-MANUAL-ASK."
      },
    })
    const cases: TuiCaseResult[] = []
    await runDrill(cases, runtime(fx, tui, calls))
    expect(cases.map((row) => row.id)).toEqual([
      "DRILL-ALLOW",
      "DRILL-DENY",
      "DRILL-MANUAL-ASK",
      "DRILL-RELOAD",
      "DRILL-FAILING-ASSERTION",
    ])
    expect(cases.every((row) => row.result === "passed")).toBe(true)
    expect(cases[1]?.observed).toContain("Blocked by your organization's policy")
    expect(cases[2]?.screenshots).toEqual([
      "screenshots/DRILL-MANUAL-ASK-prompt.png",
      "screenshots/DRILL-MANUAL-ASK-after.png",
    ])
    expect(cases[3]?.screenshots).toEqual([
      "screenshots/DRILL-RELOAD-allow.png",
      "screenshots/DRILL-RELOAD-deny.png",
    ])
    expect(cases[4]?.observed).toContain("deliberate assertion rejected as expected")
    expect(tui.stopped).toBe(true)
    expect(calls.filter((entry) => entry === "cleanup")).toHaveLength(1)
    expect(fx.stopCalls).toBe(1)
  })

  test("records all drill cases failed when setup fails and still cleans up", async () => {
    const fx = new FakeFixture()
    const calls: string[] = []
    const cases: TuiCaseResult[] = []
    await runDrill(
      cases,
      runtime(fx, undefined, calls, {
        setup: async () => {
          calls.push("setup")
          throw new Error("drill setup failed")
        },
      }),
    )
    expect(cases.map((row) => row.id)).toEqual([
      "DRILL-ALLOW",
      "DRILL-DENY",
      "DRILL-MANUAL-ASK",
      "DRILL-RELOAD",
      "DRILL-FAILING-ASSERTION",
    ])
    expect(cases.every((row) => row.result === "failed")).toBe(true)
    expect(cases[0]?.error).toContain("Drill aborted: drill setup failed")
    expect(calls).toEqual(["setup", "cleanup"])
  })

  test("records the original failure and aborts remaining cases when diagnostic capture throws", async () => {
    const fx = new FakeFixture()
    const calls: string[] = []
    const tui = new FakeTui()
    tui.screen = () => {
      throw new Error("drill screen exploded")
    }
    tui.shot = () => {
      throw new Error("drill shot exploded")
    }
    tui.log = () => {
      throw new Error("drill log exploded")
    }
    const cases: TuiCaseResult[] = []
    await runDrill(cases, runtime(fx, tui, calls))
    expect(cases).toHaveLength(5)
    expect(cases.every((row) => row.result === "failed")).toBe(true)
    expect(cases[0]?.error).toContain("drill screen exploded")
    expect(cases[1]?.error).toContain("Drill aborted: drill screen exploded")
    expect(cases[0]?.screenshots).toEqual([])
    expect(cases[0]?.observed).toContain("(terminal capture unavailable: drill screen exploded)")
    expect(calls.filter((entry) => entry === "cleanup")).toHaveLength(1)
  })

  test("aborts remaining drill cases when a probe times out", async () => {
    const fx = new FakeFixture()
    const calls: string[] = []
    const tui = new FakeTui({
      onSend(instance, text) {
        instance.screenText = `stuck on ${text}`
      },
    })
    const cases: TuiCaseResult[] = []
    await runDrill(
      cases,
      runtime(fx, tui, calls, {
        waitTimeout: 60,
      }),
    )
    expect(cases[0]?.result).toBe("failed")
    expect(cases.slice(1).every((row) => row.result === "failed")).toBe(true)
    expect(cases[0]?.error).toContain("Timed out waiting for DRILL-ALLOW completion")
    expect(cases.at(-1)?.error).toContain("Drill aborted")
    expect(tui.stopped).toBe(true)
  })
})
