import { expect, test } from "bun:test"
import { Terminal } from "@xterm/headless"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { foreground, sampleForeground } from "../src/terminal-activity/foreground"
import { observe, report } from "../src/terminal-activity/observer"

import { screenActivity } from "../src/terminal-activity/screen"

const packet = (state: string, time: number, agent = "kilo") => `\x1b]777;${agent};activity;1;${state};${time}\x07`
async function write(observer: ReturnType<typeof observe>, term: Terminal, data: string) {
  observer.writeReports(data)
  await new Promise<void>((resolve) => term.write(data, resolve))
}
const screen = () => {
  const term = new Terminal({ allowProposedApi: true })
  return { term, [Symbol.dispose]: () => term.dispose() }
}

test("validates report versions, fields and TTL, including packets from the future", () => {
  for (const data of [
    "notify;message",
    "pi;activity;1;busy;85000",
    "pi;activity;1;busy;105001",
    "kilo;activity;1;unknown;100000",
    "kilo;activity;1;busy;NaN",
    "kilo;activity;1;busy;100000;extra",
    "kilo;activity;2;busy;100000",
  ])
    expect(report(data, 100_000)).toBeUndefined()
  expect(report("pi;activity;1;waiting;85001", 100_000)?.expires).toBe(100_001)
  expect(report("kilo;activity;1;busy;105000", 100_000)?.expires).toBe(115_000)
})

test("semantic Pi reports override the screen, expire, and do not survive a change of job", async () => {
  using fixture = screen()
  const term = fixture.term
  let now = 100_000
  const observer = observe(term, "foreground", () => now)
  observer.foreground({ agent: "pi", pid: 1 })
  const split = packet("waiting", now, "pi")
  await write(observer, term, `\x1b[32m⠋ Working... (esc to interrupt)\x1b[0m${split.slice(0, 10)}`)
  expect(observer.state()).toBe("busy")
  await write(observer, term, split.slice(10))
  expect(observer.state()).toBe("waiting")
  await write(observer, term, packet("busy", now - 1, "pi"))
  expect(observer.state()).toBe("waiting")
  now += 1
  await write(observer, term, packet("idle", now, "pi"))
  expect(observer.state()).toBe("idle")
  now += 15_000
  expect(observer.state()).toBe("busy")
  await write(observer, term, "\r\x1b[2KPi prompt")
  expect(observer.state()).toBe("idle")
  await write(observer, term, packet("waiting", now, "pi"))
  observer.foreground(null)
  expect(observer.state()).toBe("idle")
  observer.foreground({ agent: "pi", pid: 2 })
  expect(observer.state()).toBe("idle")
})

test("unknown foreground jobs cannot activate screen patterns or reports; no native probe permits reports only", async () => {
  using native = screen()
  const observer = observe(native.term, "foreground", () => 100_000)
  await write(observer, native.term, `Working...\r\n${packet("busy", 100_000)}`)
  expect(observer.state()).toBe("idle")
  using generic = screen()
  const semantic = observe(generic.term, "reports", () => 100_000)
  await write(semantic, generic.term, "Working...")
  expect(semantic.state()).toBe("idle")
  await write(semantic, generic.term, packet("busy", 100_000))
  expect(semantic.state()).toBe("busy")
})

test("the reports-only reader handles split OSC packets without a VT and preserves expiry", () => {
  let now = 100_000
  const observer = observe(undefined, "kilo", () => now)
  observer.writeReports(packet("busy", now, "pi"))
  expect(observer.state()).toBe("idle")
  const retry = packet("retry", now).replace("\x07", "\x1b\\")
  for (const char of retry) observer.writeReports(char)
  expect(observer.state()).toBe("retry")
  now += 15_000
  expect(observer.state()).toBe("idle")
  observer.writeReports("\x1b]777;" + "x".repeat(1_000_000))
  observer.writeReports("\x07" + packet("busy", now).replace("\x1b]", "\x9d").replace("\x07", "\x9c"))
  expect(observer.state()).toBe("busy")
})

test("an unavailable process probe falls back to fresh reports but does not use screen evidence", async () => {
  using fixture = screen()
  const dir = await mkdtemp(path.join(os.tmpdir(), "terminal-probe-"))
  let now = 100_000
  const observer = observe(fixture.term, "foreground", () => now)
  try {
    expect(await sampleForeground([1], path.join(dir, "missing-ps"))).toEqual({ kind: "unavailable" })
    await write(observer, fixture.term, `Working...\r\n${packet("waiting", now, "pi")}`)
    expect(observer.state()).toBe("idle")
    observer.foreground(undefined)
    expect(observer.state()).toBe("waiting")
    await write(observer, fixture.term, packet("busy", now, "kilo"))
    expect(observer.state()).toBe("busy")
    now += 15_000
    expect(observer.state()).toBe("idle")
  } finally {
    await rm(dir, { recursive: true })
  }
})

test("matches only known foreground executions, including a runtime shim, not arbitrary arguments", () => {
  const jobs = foreground(
    `
    100 100 200 Ss /bin/zsh -l
    111 111 200 S  /usr/local/bin/claude
    200 200 200 S+ /usr/bin/tail -f /tmp/codex
    101 101 201 Ss /bin/zsh -l
    201 201 201 S+ /usr/bin/node /usr/local/bin/pi
    102 102 202 Ss /bin/zsh -l
    202 202 202 S+ /a/codex
    103 103 203 Ss /bin/zsh -l
    203 203 203 T+ /a/claude
  `,
    [100, 101, 102, 103, 104],
  )
  expect(jobs.get(100)).toBeNull()
  expect(jobs.get(101)).toEqual({ agent: "pi", pid: 201 })
  expect(jobs.get(102)).toEqual({ agent: "codex", pid: 202 })
  expect(jobs.get(103)).toBeNull()
  expect(jobs.has(104)).toBe(false)
})

test("known agents default to idle, and specific visible permission controls beat working chrome", () => {
  expect(screenActivity("pi", ["Copypasted logs: Working..."])).toBe("idle")
  expect(screenActivity("pi", ["── ⠋ Working ──────", "", "────────────", "/repo", "model"])).toBe("busy")
  expect(screenActivity("pi", ["→ Yes", "No", "↑↓ navigate  enter select  escape/ctrl+c cancel", "────"])).toBe(
    "waiting",
  )
  expect(screenActivity("pi", ["→ Yes", "No"])).toBe("idle")
  expect(screenActivity("codex", ["codex> Explain how to press esc to interrupt"])).toBe("idle")
  const working = "• Working (5s • esc to interrupt)"
  expect(screenActivity("codex", [working])).toBe("busy")
  expect(screenActivity("codex", [working, "Would you like to run the following command?", "1. Yes, proceed"])).toBe(
    "waiting",
  )
  expect(screenActivity("claude", ["✻ Coalescing… (esc to interrupt)"])).toBe("busy")
  expect(screenActivity("claude", ["❯", "────────────", "⏵⏵ auto mode on · esc to interrupt"])).toBe("busy")
  expect(
    screenActivity("claude", [
      "✢ Generating… (3s · ↓ 357 tokens · thought for 1s)",
      "❯",
      "────────────",
      "⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt · ← for agents       ◐ medium",
    ]),
  ).toBe("busy")
  expect(
    screenActivity("claude", [
      "✻ Brewed for 3s · done 12:15 PM",
      "❯",
      "────────────",
      "⏵⏵ auto mode on (shift+tab to cycle) · ← for agents       ◐ medium",
    ]),
  ).toBe("idle")
  expect(screenActivity("claude", ["❯", "────────────", "⏵⏵ auto mode on (shift+tab to cycle)"])).toBe("idle")
  expect(screenActivity("claude", ["❯ Explain how to use esc to interrupt"])).toBe("idle")
  expect(screenActivity("claude", ["Would you like to proceed?", "❯ 1. Yes", "2. No"])).toBe("waiting")
  expect(screenActivity("claude", ["Do you want to proceed?", "❯ 1. Yes", "2. No"])).toBe("waiting")
  expect(screenActivity("opencode", ["Permission required", "Allow once", "Reject"])).toBe("waiting")
  expect(screenActivity("opencode", ["⠙ esc interrupt · 1 subagent · Build · gpt-5 · ctrl+y menu"])).toBe("busy")
  expect(screenActivity("kilo", ["* ctrl+c stop"])).toBe("busy")
  expect(screenActivity("kilo", ["explain how to stop · Build"])).toBe("idle")
  expect(screenActivity("droid", ["Please login with your Factory account to continue.", "", "> Login", "Exit"])).toBe(
    "waiting",
  )
  expect(screenActivity("droid", ["Login", "Exit"])).toBe("idle")
  expect(
    screenActivity("droid", [
      "Please login with your Factory account to continue.",
      "> Login",
      "Exit",
      "$ droid exec check",
    ]),
  ).toBe("idle")
  expect(
    screenActivity("droid", [
      "Please login with your Factory account to continue.",
      "Login",
      "> Sign in to a Factory Custom Deployment",
      "Exit",
    ]),
  ).toBe("waiting")
})
