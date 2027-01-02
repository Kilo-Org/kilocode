import { describe, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  captureShotBestEffort,
  closeDialog,
  enterCommand,
  launchTui,
  logContent,
  openSlash,
  openSlashFull,
  reloadPolicy,
  screenBestEffort,
  submit,
  waitFor,
  waitScreen,
  writeTuiLog,
} from "../script/managed-policy/tmux"
import { FakeTui } from "./managed-policy-tui-harness"

const launchTuiTest = process.platform === "win32" ? test.skip : test

describe("CLI/TUI tmux helpers", () => {
  test("waitFor returns accepted values and rejects with the latest capture on timeout", async () => {
    let calls = 0
    const value = await waitFor(
      () => ++calls,
      (current) => current >= 2,
      500,
      "counter",
    )
    expect(value).toBe(2)
    await expect(waitFor(() => "still waiting", () => false, 40, "never")).rejects.toThrow(
      "Timed out waiting for never; latest=still waiting",
    )
  })

  test("waitScreen, submit, commands, slash helpers, and closeDialog drive the TUI", async () => {
    const tui = new FakeTui({
      onSend(instance, text) {
        if (text === "/connect") instance.screenText = "Connect an integration"
        if (text === "prompt") instance.screenText = "thinking"
        if (text === "done") instance.screenText = "finished"
      },
    })
    await submit(tui, "done")
    expect(tui.events).toEqual(["send:done", "enter"])
    expect(await waitScreen(tui, /finished/, 100, "completion")).toContain("finished")
    await submit(tui, "prompt")
    expect(await waitScreen(tui, /thinking/, 100, "thinking")).toBe("thinking")
    const guarded = new FakeTui()
    await expect(waitScreen(guarded, /missing/, 40, "missing screen")).rejects.toThrow("Timed out waiting for missing screen")
    await enterCommand(tui, "cmd")
    expect(tui.sent.at(-1)).toBe("cmd")
    expect(await openSlash(tui, "/connect", /Connect an integration/, "provider dialog")).toBe(
      "Connect an integration",
    )
    expect(await openSlashFull(tui, "/connect", /Connect an integration/, "provider dialog")).toBe(
      "Connect an integration",
    )
    await closeDialog(tui)
    expect(tui.escapes).toBe(1)
  })

  test("waitScreen applies the transcript transform before matching", async () => {
    const tui = new FakeTui()
    tui.screenText = "old E2E 1: probe new E2E 1: probe Finished CASE."
    const value = await waitScreen(
      tui,
      /Finished CASE\./,
      100,
      "transformed",
      (text) => text.slice(text.lastIndexOf("E2E 1: probe")),
    )
    expect(value).toBe("E2E 1: probe Finished CASE.")
  })

  test("logContent never produces zero-byte logs", () => {
    expect(logContent("")).toBe("(empty terminal capture)\n")
    expect(logContent("   \n")).toBe("(empty terminal capture)\n")
    expect(logContent("actual failure screen")).toBe("actual failure screen")
  })

  test("reloadPolicy waits for a matching policy fetch and reports timeouts", async () => {
    const tui = new FakeTui()
    tui.env = { HOME: "/tmp/fake-home", PATH: "" }
    const fetches: number[] = []
    const fx = { workspace: "/tmp/fake-workspace", policyFetches: () => [...fetches] }
    await reloadPolicy(tui, fx, 2, "policy reload", {
      timeout: 500,
      settle: 30,
      reload: async () => {
        fetches.push(2)
      },
    })
    expect(fetches).toEqual([2])

    await expect(
      reloadPolicy(tui, fx, 3, "missing revision", { timeout: 60, settle: 20, reload: async () => {} }),
    ).rejects.toThrow("Timed out waiting for missing revision")
  })

  test("diagnostic helpers never throw when terminal capture fails", async () => {
    const tui = new FakeTui()
    tui.screen = () => {
      throw new Error("capture broke")
    }
    tui.shot = () => {
      throw new Error("shot broke")
    }
    tui.log = () => {
      throw new Error("log broke")
    }
    expect(screenBestEffort(undefined)).toBe("")
    expect(screenBestEffort(tui)).toBe("(terminal capture unavailable: capture broke)")
    expect(() => writeTuiLog(tui, "x", "y")).not.toThrow()
    expect(await captureShotBestEffort(tui, "x")).toBeUndefined()
    expect(await captureShotBestEffort(undefined, "x")).toBeUndefined()
  })

  launchTuiTest("launchTui fails readiness when xterm exits instead of accepting blank captures", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-tmux-liveness-"))
    const bin = join(root, "bin")
    const artifacts = join(root, "artifacts")
    mkdirSync(bin, { recursive: true })
    const tmux = `#!/bin/sh
case "$*" in
  *new-session*) exit 0 ;;
  *capture-pane*) echo "Fix a TODO in the codebase" ;;
  *kill-server*) exit 0 ;;
  *) exit 0 ;;
esac
`
    const xterm = "#!/bin/sh\nexit 1\n"
    writeFileSync(join(bin, "tmux"), tmux)
    writeFileSync(join(bin, "xterm"), xterm)
    chmodSync(join(bin, "tmux"), 0o755)
    chmodSync(join(bin, "xterm"), 0o755)
    const previous = process.env.KILO_ARTIFACTS
    process.env.KILO_ARTIFACTS = artifacts
    try {
      const probe = { env: { PATH: `${bin}:${previousPath()}` }, workspace: root }
      await expect(launchTui(probe)).rejects.toThrow(/xterm exited/)
      const logs = join(artifacts, "logs")
      if (existsSync(logs)) {
        const debug = join(logs, "launch-lab1.txt")
        if (existsSync(debug)) {
          expect(Bun.file(debug).size).toBeGreaterThan(0)
        }
      }
    } finally {
      if (previous == null) delete process.env.KILO_ARTIFACTS
      else process.env.KILO_ARTIFACTS = previous
      rmSync(root, { recursive: true, force: true })
    }
  })

  launchTuiTest("launchTui fails readiness when xterm is terminated by a signal", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-tmux-signal-"))
    const bin = join(root, "bin")
    const artifacts = join(root, "artifacts")
    mkdirSync(bin, { recursive: true })
    writeFileSync(
      join(bin, "tmux"),
      `#!/bin/sh
case "$*" in
  *new-session*) exit 0 ;;
  *capture-pane*) echo "Fix a TODO in the codebase" ;;
  *kill-server*) exit 0 ;;
  *) exit 0 ;;
esac
`,
    )
    writeFileSync(join(bin, "xterm"), "#!/bin/sh\nkill -TERM $$\n")
    chmodSync(join(bin, "tmux"), 0o755)
    chmodSync(join(bin, "xterm"), 0o755)
    const previous = process.env.KILO_ARTIFACTS
    process.env.KILO_ARTIFACTS = artifacts
    try {
      const probe = { env: { PATH: `${bin}:${previousPath()}` }, workspace: root }
      await expect(launchTui(probe)).rejects.toThrow(/xterm exited.*signal SIGTERM/)
    } finally {
      if (previous == null) delete process.env.KILO_ARTIFACTS
      else process.env.KILO_ARTIFACTS = previous
      rmSync(root, { recursive: true, force: true })
    }
  })
})

function previousPath() {
  return process.env.PATH ?? "/usr/bin:/bin"
}
