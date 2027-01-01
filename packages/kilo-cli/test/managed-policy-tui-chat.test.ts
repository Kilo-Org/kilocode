import { describe, expect, test } from "bun:test"
import { MANAGED_POLICY_CONTEXT_TOKENS } from "@kilocode/kilo-e2e/managed-policy"
import { buildChatScenarios, type ChatScenario } from "@kilocode/kilo-e2e/managed-policy/scenarios"
import { runChatGroup, type ChatRuntime } from "../script/managed-policy/chat"
import type { TuiCaseResult } from "../script/managed-policy/report"
import { FakeFixture, FakeTui, promptId } from "./managed-policy-tui-harness"

function scenario(id: string): ChatScenario {
  const found = buildChatScenarios(MANAGED_POLICY_CONTEXT_TOKENS).find((item) => item.id === id)
  if (!found) throw new Error(`Missing chat scenario ${id}`)
  return found
}

function runtime(fx: FakeFixture, launch: () => Promise<FakeTui>, calls: string[]): ChatRuntime {
  return {
    setup: async () => {
      calls.push("setup")
      return { root: "/tmp/fake-root", home: "/tmp/fake-home", fixture: fx }
    },
    cleanup: (ctx) => {
      calls.push("cleanup")
      ctx?.fixture.stop()
    },
    launch: () => launch(),
    clearPolicyCache: () => {},
    reloadPolicy: async (_tui, _fx, revision) => {
      calls.push(`reload:${revision}`)
      fx.fetches.push(revision)
    },
    sleep: async () => {},
    timeouts: { reload: 500, detect: 500, complete: 500, restart: 500 },
  }
}

describe("CLI/TUI chat group runner", () => {
  test("runs success, prompt, and deny scenarios using the v2 fixture contract", async () => {
    const fx = new FakeFixture()
    const calls: string[] = []
    let pendingAsk = false
    let justSubmitted = false
    const tui = new FakeTui({
      onSend(instance, text) {
        const id = promptId(text)
        justSubmitted = true
        if (id === "BIN-04-ask") {
          pendingAsk = true
          instance.screenText =
            "Permission required Your organization requires a one-time approval for this action. Allow once ctrl+p commands"
          return
        }
        if (id === "BIN-01-neutral" || id === "BIN-05-deny") {
          instance.screenText = `Finished ${id}. ctrl+p commands`
        }
      },
      onEnter(instance) {
        if (justSubmitted) {
          justSubmitted = false
          return
        }
        if (!pendingAsk) return
        pendingAsk = false
        instance.screenText = "Finished BIN-04-ask. ctrl+p commands"
      },
    })
    const cases: TuiCaseResult[] = []
    await runChatGroup(
      {
        id: "chat",
        options: {},
        scenarios: [scenario("BIN-01-neutral"), scenario("BIN-04-ask"), scenario("BIN-05-deny")],
        cases,
      },
      runtime(fx, async () => tui, calls),
    )
    expect(cases.map((row) => row.result)).toEqual(["passed", "passed", "passed"])
    expect(cases.map((row) => row.id)).toEqual(["BIN-01-neutral", "BIN-04-ask", "BIN-05-deny"])
    expect(fx.policies).toHaveLength(3)
    expect(fx.scripts).toHaveLength(3)
    expect(fx.scripts[0]?.at(-1)).toEqual({ kind: "text", text: "Finished BIN-01-neutral." })
    expect(cases[1]?.screenshots).toEqual(["screenshots/BIN-04-ask.png", "screenshots/BIN-04-ask-after.png"])
    expect(cases[2]?.toolResults?.join("\n")).toContain('Tool "read" is blocked by your organization\'s policy.')
    expect(calls.filter((entry) => entry === "cleanup")).toHaveLength(1)
    expect(tui.stopped).toBe(true)
    expect(tui.enters).toBe(4)
  })

  test("records missing-tool scenarios as not_applicable with fixture evidence", async () => {
    const fx = new FakeFixture()
    const calls: string[] = []
    const tui = new FakeTui({
      onSend(instance, text) {
        fx.missing = ["list"]
        instance.screenText = `tool missing after ${text}`
      },
    })
    const cases: TuiCaseResult[] = []
    await runChatGroup(
      { id: "chat", options: {}, scenarios: [scenario("KEYS-03-list-missing")], cases },
      runtime(fx, async () => tui, calls),
    )
    expect(cases).toHaveLength(1)
    expect(cases[0]).toMatchObject({
      id: "KEYS-03-list-missing",
      result: "not_applicable",
      missingTools: ["list"],
    })
    expect(cases[0]?.screenshots).toEqual(["screenshots/KEYS-03-list-missing-not-applicable.png"])
  })

  test("fails a case when completion times out even if the expected error is in tool results", async () => {
    const fx = new FakeFixture()
    const calls: string[] = []
    const first = new FakeTui({
      onSend(instance, text) {
        instance.screenText = `waiting for ${text}`
      },
    })
    const second = new FakeTui()
    let launches = 0
    const cases: TuiCaseResult[] = []
    const rt = runtime(
      fx,
      async () => {
        launches++
        return launches === 1 ? first : second
      },
      calls,
    )
    rt.timeouts = { reload: 500, detect: 500, complete: 60, restart: 500 }
    await runChatGroup(
      { id: "chat", options: {}, scenarios: [scenario("BIN-05-deny")], cases },
      rt,
    )
    expect(cases).toHaveLength(1)
    expect(cases[0]?.result).toBe("failed")
    expect(cases[0]?.error).toContain("Timed out waiting for BIN-05-deny completion")
    expect(cases[0]?.screenshots).toEqual(["screenshots/BIN-05-deny-failed.png"])
    expect(launches).toBe(2)
    expect(first.stopped).toBe(true)
    expect(second.stopped).toBe(true)
    expect(calls).toContain("cleanup")
  })

  test("marks remaining scenarios failed when restarting the TUI fails after a case error", async () => {
    const fx = new FakeFixture()
    const calls: string[] = []
    const first = new FakeTui({
      onSend(instance, text) {
        instance.screenText = `waiting for ${text}`
      },
    })
    let launches = 0
    const cases: TuiCaseResult[] = []
    const rt = runtime(
      fx,
      async () => {
        launches++
        if (launches === 1) return first
        throw new Error("relaunch failed")
      },
      calls,
    )
    rt.timeouts = { reload: 500, detect: 60, complete: 60, restart: 500 }
    await runChatGroup(
      {
        id: "chat",
        options: {},
        scenarios: [scenario("BIN-01-neutral"), scenario("BIN-02-allow")],
        cases,
      },
      rt,
    )
    expect(cases.map((row) => row.result)).toEqual(["failed", "failed"])
    expect(cases[0]?.error).toContain("Expected /Finished BIN-01-neutral")
    expect(cases[1]?.error).toContain("TUI restart failed after BIN-01-neutral")
    expect(launches).toBe(2)
    expect(calls.filter((entry) => entry === "cleanup")).toHaveLength(1)
  })

  test("records the original failure when diagnostic capture also throws", async () => {
    const fx = new FakeFixture()
    const calls: string[] = []
    const broken = new FakeTui({
      onSend(instance) {
        instance.screenText = "captured"
      },
    })
    broken.screen = () => {
      throw new Error("screen exploded")
    }
    broken.shot = () => {
      throw new Error("shot exploded")
    }
    broken.log = () => {
      throw new Error("log exploded")
    }
    const healthy = new FakeTui()
    let launches = 0
    const cases: TuiCaseResult[] = []
    const rt = runtime(
      fx,
      async () => {
        launches++
        return launches === 1 ? broken : healthy
      },
      calls,
    )
    await runChatGroup(
      { id: "chat", options: {}, scenarios: [scenario("BIN-01-neutral")], cases },
      rt,
    )
    expect(launches).toBe(2)
    expect(cases).toHaveLength(1)
    expect(cases[0]?.result).toBe("failed")
    expect(cases[0]?.error).toContain("screen exploded")
    expect(cases[0]?.observed).toContain("(terminal capture unavailable: screen exploded)")
    expect(cases[0]?.screenshots).toEqual([])
    expect(calls.filter((entry) => entry === "cleanup")).toHaveLength(1)
  })

  test("records every scenario as failed when session setup fails", async () => {
    const fx = new FakeFixture()
    const calls: string[] = []
    let launched = false
    const cases: TuiCaseResult[] = []
    const rt: ChatRuntime = {
      setup: async () => {
        calls.push("setup")
        throw new Error("setup exploded")
      },
      cleanup: () => {
        calls.push("cleanup")
      },
      launch: async () => {
        launched = true
        return new FakeTui()
      },
      sleep: async () => {},
    }
    await runChatGroup(
      {
        id: "chat",
        options: {},
        scenarios: [scenario("BIN-01-neutral"), scenario("BIN-02-allow")],
        cases,
      },
      rt,
    )
    expect(launched).toBe(false)
    expect(calls).toEqual(["setup", "cleanup"])
    expect(cases).toHaveLength(2)
    expect(cases.every((row) => row.result === "failed")).toBe(true)
    expect(cases[0]?.error).toContain("Session setup failed: Error: setup exploded")
    expect(fx.stopCalls).toBe(0)
  })
})
