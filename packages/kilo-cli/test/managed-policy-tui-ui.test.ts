import { describe, expect, test } from "bun:test"
import type { UiScenario } from "@kilocode/kilo-e2e/managed-policy/scenarios"
import type { TuiCaseResult } from "../script/managed-policy/report"
import { runUiCase, type UiRuntime } from "../script/managed-policy/ui"
import { FakeFixture, FakeTui } from "./managed-policy-tui-harness"

function scenario(overrides: Partial<UiScenario> & Pick<UiScenario, "id" | "action">): UiScenario {
  return {
    title: overrides.id,
    policy: { kind: "document" },
    expect: {},
    attribution: "org",
    ...overrides,
  }
}

function runtime(fx: FakeFixture, tui: FakeTui, calls: string[], extra: Partial<UiRuntime> = {}): UiRuntime {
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
      return tui
    },
    reloadPolicy: async (_tui, _fx, revision) => {
      calls.push(`reload:${revision}`)
      fx.fetches.push(revision)
    },
    waitTimeout: 200,
    ...extra,
  }
}

describe("CLI/TUI UI scenario runner", () => {
  test("waits for the specific tooltip predicate instead of a broad auto-approve match", async () => {
    const fx = new FakeFixture()
    const calls: string[] = []
    const tui = new FakeTui({
      onSend(instance, text) {
        if (text === "/auto-approve") instance.screenText = "Toggle auto-approve"
      },
    })
    const original = tui.screen.bind(tui)
    let reads = 0
    tui.screen = () => {
      reads++
      if (tui.sent.includes("/auto-approve") && reads > 1) {
        return "Your organization has disabled automatic approval, so this action needs your approval."
      }
      return original()
    }
    const cases: TuiCaseResult[] = []
    await runUiCase(
      scenario({
        id: "CFG-SHIELD-TEST",
        action: "shield",
        expect: { tooltip: /disabled automatic approval/ },
      }),
      cases,
      runtime(fx, tui, calls),
    )
    expect(cases[0]?.result).toBe("passed")
    expect(cases[0]?.observed).toContain("disabled automatic approval")
    expect(cases[0]?.screenshots).toEqual(["screenshots/CFG-SHIELD-TEST.png"])
    expect(fx.scripts[0]?.[0]).toMatchObject({ usage: { input: 2_000_000, output: 1_500_000 } })
  })

  test("marks the about scenario not_applicable when the telemetry toggle is absent", async () => {
    const fx = new FakeFixture()
    const calls: string[] = []
    const tui = new FakeTui({
      onSend(instance, text) {
        if (text === "/about") instance.screenText = "About Kilo CLI Version 0.0.0"
      },
    })
    const cases: TuiCaseResult[] = []
    await runUiCase(
      scenario({
        id: "CFG-ABOUT-TEST",
        action: "about",
        expect: { text: /Telemetry/ },
      }),
      cases,
      runtime(fx, tui, calls),
    )
    expect(cases[0]).toMatchObject({
      result: "not_applicable",
      attribution: "N/A — no TUI settings surface",
    })
    expect(cases[0]?.screenshots).toEqual(["screenshots/CFG-ABOUT-TEST.png"])
    expect(tui.escapes).toBe(1)
  })

  test("records provider dialog mismatches as failed with screenshot, log, and cleanup", async () => {
    const fx = new FakeFixture()
    const calls: string[] = []
    const tui = new FakeTui({
      onSend(instance, text) {
        if (text === "/connect") instance.screenText = "Connect an integration Kilo"
      },
    })
    const cases: TuiCaseResult[] = []
    await runUiCase(
      scenario({
        id: "CFG-PROVIDERS-FAIL",
        action: "providers",
        expect: { text: /local inference credentials/ },
      }),
      cases,
      runtime(fx, tui, calls),
    )
    expect(cases[0]?.result).toBe("failed")
    expect(cases[0]?.error).toContain("Expected /local inference credentials/")
    expect(cases[0]?.screenshots).toEqual(["screenshots/CFG-PROVIDERS-FAIL-failed.png"])
    expect(tui.logs.some((entry) => entry.name === "CFG-PROVIDERS-FAIL-failed")).toBe(true)
    expect(calls.filter((entry) => entry === "cleanup")).toHaveLength(1)
    expect(tui.stopped).toBe(true)
  })

  test("applies expect.absent consistently across UI actions", async () => {
    const probes: { scenario: UiScenario; screen: (text: string) => string }[] = [
      {
        scenario: scenario({
          id: "CFG-ABSENT-SETTINGS",
          action: "autoApproveSettings",
          expect: { absent: /Telemetry/ },
        }),
        screen: () => "Settings Telemetry enabled",
      },
      {
        scenario: scenario({
          id: "CFG-ABSENT-ABOUT",
          action: "about",
          expect: { text: /Telemetry/, absent: /Telemetry/ },
        }),
        screen: () => "About Kilo CLI Telemetry",
      },
      {
        scenario: scenario({
          id: "CFG-ABSENT-SHIELD",
          action: "shield",
          expect: { absent: /unrestricted/ },
        }),
        screen: () => "Auto-approve unrestricted",
      },
      {
        scenario: scenario({
          id: "CFG-ABSENT-TURN",
          action: "turn",
          expect: { text: /Finished CFG-ABSENT-TURN\./, absent: /blocked by your organization/ },
        }),
        screen: (text) => `${text} Finished CFG-ABSENT-TURN. blocked by your organization`,
      },
      {
        scenario: scenario({
          id: "CFG-ABSENT-ERROR",
          action: "turn",
          policy: { kind: "update-required" },
          resolvePolicy: { kind: "document" },
          expect: { errorCard: /policy schema update/, absent: /blocked by your organization/ },
        }),
        screen: (text) => `${text} policy schema update blocked by your organization`,
      },
    ]
    for (const probe of probes) {
      const fx = new FakeFixture()
      const calls: string[] = []
      const tui = new FakeTui({
        onSend(instance, text) {
          if (text === "/settings" || text === "/about" || text === "/auto-approve") {
            instance.screenText = probe.screen(text)
            return
          }
          instance.screenText = probe.screen(text)
        },
      })
      const cases: TuiCaseResult[] = []
      await runUiCase(probe.scenario, cases, runtime(fx, tui, calls))
      expect(cases[0]?.result, probe.scenario.id).toBe("failed")
      expect(cases[0]?.error, probe.scenario.id).toContain("Unexpected")
      expect(calls.filter((entry) => entry === "cleanup"), probe.scenario.id).toHaveLength(1)
    }
  })

  test("records the original failure when diagnostic capture also throws", async () => {
    const fx = new FakeFixture()
    const calls: string[] = []
    const tui = new FakeTui({
      onSend(instance, text) {
        if (text === "/connect") instance.screenText = "Connect an integration"
      },
    })
    tui.screen = () => {
      throw new Error("ui screen exploded")
    }
    tui.shot = () => {
      throw new Error("ui shot exploded")
    }
    tui.log = () => {
      throw new Error("ui log exploded")
    }
    const cases: TuiCaseResult[] = []
    await runUiCase(
      scenario({ id: "CFG-DIAGNOSTIC", action: "providers", expect: { text: /anything/ } }),
      cases,
      runtime(fx, tui, calls),
    )
    expect(cases[0]?.result).toBe("failed")
    expect(cases[0]?.error).toContain("ui screen exploded")
    expect(cases[0]?.observed).toContain("(terminal capture unavailable: ui screen exploded)")
    expect(cases[0]?.screenshots).toEqual([])
    expect(calls.filter((entry) => entry === "cleanup")).toHaveLength(1)
  })

  test("recovers a turn error card after policy reload and runs the follow-up prompt", async () => {
    const fx = new FakeFixture()
    const calls: string[] = []
    const tui = new FakeTui({
      onSend(instance) {
        if (instance.sent.length === 1) instance.screenText = "Organization policy schema requires an update"
        else instance.screenText = "Finished CFG-RECOVER-TEST."
      },
    })
    const rt = runtime(fx, tui, calls, {
      reloadPolicy: async (_tui, _fx, revision) => {
        calls.push(`reload:${revision}`)
        fx.fetches.push(revision)
        tui.screenText = "Ready"
      },
    })
    const cases: TuiCaseResult[] = []
    await runUiCase(
      scenario({
        id: "CFG-RECOVER-TEST",
        action: "turn",
        policy: { kind: "update-required" },
        resolvePolicy: { kind: "document" },
        expect: {
          errorCard: /schema requires an update/,
          textAfter: /Finished CFG-RECOVER-TEST\./,
        },
      }),
      cases,
      rt,
    )
    expect(cases[0]?.result).toBe("passed")
    expect(cases[0]?.observed).toContain("error card cleared after policy resolved and reload")
    expect(cases[0]?.screenshots).toEqual([
      "screenshots/CFG-RECOVER-TEST.png",
      "screenshots/CFG-RECOVER-TEST-resolved.png",
      "screenshots/CFG-RECOVER-TEST-after.png",
    ])
    expect(calls.some((entry) => entry.startsWith("reload:"))).toBe(true)
  })
})
