import { describe, expect, test } from "bun:test"
import type { TuiCaseResult } from "../script/managed-policy/report"
import { runReloadCase, type ReloadRuntime } from "../script/managed-policy/reload"
import { FakeFixture, FakeTui } from "./managed-policy-tui-harness"

function runtime(fx: FakeFixture, tui: FakeTui, calls: string[], timeouts?: ReloadRuntime["timeouts"]): ReloadRuntime {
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
    timeouts: timeouts ?? { wait: 500, prompt: 500, turn: 500 },
  }
}

function maybe(value: TuiCaseResult | undefined) {
  if (!value) throw new Error("Expected a reload case result")
  return value
}

describe("CLI/TUI reload probes", () => {
  test("RL-01 opens the provider dialog before and after BYOK revocation reload", async () => {
    const fx = new FakeFixture()
    const calls: string[] = []
    const tui = new FakeTui({
      onSend(instance, text) {
        if (text !== "/connect") return
        instance.screenText = fx.flags.byokDeny
          ? "Connect an integration Your organization restricts local inference credentials"
          : "Connect an integration Kilo"
      },
    })
    const cases: TuiCaseResult[] = []
    await runReloadCase({ id: "RL-01-reload-policy-ui", title: "Reload policy UI" }, cases, runtime(fx, tui, calls))
    const entry = maybe(cases[0])
    expect(entry.result).toBe("passed")
    expect(entry.screenshots).toEqual([
      "screenshots/RL-01-reload-policy-ui-before.png",
      "screenshots/RL-01-reload-policy-ui-after.png",
    ])
    expect(calls.filter((entry) => entry.startsWith("reload:"))).toHaveLength(1)
    expect(fx.flags.byokDeny).toBe(true)
    expect(tui.stopped).toBe(true)
  })

  test("RL-02 supplies usage for a visible session cost and toggles the footer on reload", async () => {
    const fx = new FakeFixture()
    const calls: string[] = []
    const tui = new FakeTui({
      onSend(instance, text) {
        instance.screenText = `${text} Finished RL-02-reload-dollars.`
      },
      onRaw() {
        return `status line\n${fx.flags.hideDollars ? "3500%" : "$0.032 · 3500%"}`
      },
    })
    const cases: TuiCaseResult[] = []
    await runReloadCase(
      { id: "RL-02-reload-dollars", title: "Reload dollar hiding" },
      cases,
      runtime(fx, tui, calls),
    )
    const entry = maybe(cases[0])
    expect(entry.result).toBe("passed")
    expect(entry.observed).toContain("before:")
    expect(entry.observed).toContain("hidden:")
    expect(entry.observed).toContain("restored:")
    expect(fx.scripts[0]?.at(-1)).toMatchObject({
      kind: "text",
      usage: { input: 2_000_000, output: 1_500_000 },
    })
    expect(fx.scripts[0]?.[0]).toMatchObject({ kind: "tool", tool: "read" })
    expect(calls.filter((value) => value.startsWith("reload:"))).toHaveLength(2)
  })

  test("RL-03 refuses a stale approval and waits for the revised policy fetch", async () => {
    const fx = new FakeFixture()
    const calls: string[] = []
    const tui = new FakeTui({
      onSend(instance, text) {
        instance.screenText = `${text} Permission required Allow once`
      },
      onEnter(instance) {
        if (!instance.sent.at(-1)?.startsWith("E2E RL-03-policy-revision-mid-prompt:")) return
        if (instance.enters < 2) return
        fx.fetches.push(fx.revision)
        instance.screenText =
          "Finished RL-03-policy-revision-mid-prompt. Organization permission policy changed before execution."
      },
    })
    const cases: TuiCaseResult[] = []
    await runReloadCase(
      { id: "RL-03-policy-revision-mid-prompt", title: "Revision mid prompt" },
      cases,
      runtime(fx, tui, calls),
    )
    const entry = maybe(cases[0])
    expect(entry.result).toBe("passed")
    expect(entry.observed).toContain("stale approval was refused")
    expect(entry.screenshots).toEqual([
      "screenshots/RL-03-policy-revision-mid-prompt-prompt.png",
      "screenshots/RL-03-policy-revision-mid-prompt-result.png",
    ])
  })

  test("RL-04 waits for the unrestricted denial, then asserts the restored surface is clean", async () => {
    const fx = new FakeFixture()
    const calls: string[] = []
    let commands = 0
    const tui = new FakeTui({
      onEnter(instance) {
        if (instance.sent.at(-1) !== "/auto-approve") return
        commands++
        instance.screenText = fx.flags.unrestrictedDeny
          ? "Your organization does not allow unrestricted mode."
          : "Auto-approve enabled. Permission requests are approved automatically."
      },
      onEscape(instance) {
        instance.screenText = "Ready"
      },
    })
    const cases: TuiCaseResult[] = []
    await runReloadCase(
      { id: "RL-04-reload-unrestricted", title: "Reload unrestricted" },
      cases,
      runtime(fx, tui, calls),
    )
    const entry = maybe(cases[0])
    expect(entry.result).toBe("passed")
    expect(commands).toBe(2)
    expect(entry.observed).toContain("Auto-approve enabled. Permission requests are approved automatically.")
    expect(entry.screenshots).toEqual([
      "screenshots/RL-04-reload-unrestricted-restricted.png",
      "screenshots/RL-04-reload-unrestricted-restored.png",
    ])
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
      throw new Error("reload screen exploded")
    }
    tui.shot = () => {
      throw new Error("reload shot exploded")
    }
    tui.log = () => {
      throw new Error("reload log exploded")
    }
    const cases: TuiCaseResult[] = []
    await runReloadCase(
      { id: "RL-01-reload-policy-ui", title: "Reload diagnostics" },
      cases,
      runtime(fx, tui, calls),
    )
    const entry = maybe(cases[0])
    expect(entry.result).toBe("failed")
    expect(entry.error).toContain("reload screen exploded")
    expect(entry.observed).toContain("(terminal capture unavailable: reload screen exploded)")
    expect(entry.screenshots).toEqual([])
    expect(calls.filter((value) => value === "cleanup")).toHaveLength(1)
  })

  test("RL-04 fails when the restored surface still shows the restriction message", async () => {
    const fx = new FakeFixture()
    const calls: string[] = []
    const tui = new FakeTui({
      onSend(instance, text) {
        if (text === "/auto-approve") instance.screenText = "Toggle auto-approve"
      },
      onEnter(instance) {
        if (instance.sent.at(-1) !== "/auto-approve") return
        if (fx.flags.unrestrictedDeny) {
          instance.screenText = "Your organization does not allow unrestricted mode."
        } else {
          instance.screenText =
            "Your organization does not allow unrestricted mode. Auto-approve enabled. Permission requests are approved automatically."
        }
      },
      onEscape(instance) {
        instance.screenText = "Ready"
      },
    })
    const cases: TuiCaseResult[] = []
    await runReloadCase(
      { id: "RL-04-reload-unrestricted", title: "Reload unrestricted stale" },
      cases,
      runtime(fx, tui, calls, { wait: 80, prompt: 500, turn: 500 }),
    )
    const entry = maybe(cases[0])
    expect(entry.result).toBe("failed")
    expect(entry.error).toContain("Timed out waiting for restored auto-approve surface without restriction")
    expect(calls.filter((value) => value === "cleanup")).toHaveLength(1)
    expect(tui.stopped).toBe(true)
  })
})
