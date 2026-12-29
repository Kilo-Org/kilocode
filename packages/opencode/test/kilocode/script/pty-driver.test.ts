import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { sha256 } from "../../../script/kilocode/managed-policy/prebuilt"
import {
  flowIds,
  isolatedEnv,
  main as driverMain,
  parseCli,
  registerFlow,
  replaySession,
  resolveFlow,
  runSession,
  sanitizeText,
  SessionFlowError,
  type SessionEvent,
  type SessionRecording,
} from "../../../script/kilocode/managed-policy/pty-driver"

const driver = join(import.meta.dir, "../../../script/kilocode/managed-policy/pty-driver.ts")
const bun = process.execPath

function app(input: { fresh?: boolean; secrets?: boolean; dump?: string } = {}) {
  const fresh = input.fresh
    ? `
const file = join(process.env.KILO_TEST_HOME, "state.txt")
const fresh = !existsSync(file)
if (fresh) writeFileSync(file, "state")
const banner = fresh ? "FRESH:yes" : "FRESH:no"
`
    : `const banner = "BANNER"`
  const dump = input.dump
    ? `
writeFileSync(${JSON.stringify(input.dump)}, JSON.stringify(process.env))
`
    : ""
  const secrets = input.secrets
    ? `const extra = "TOKEN: Bearer sk-live-abcdef1234567890\\nCUSTOM: topsecretvalue\\n\\x1b]0;sk-live-title-secret\\x07"`
    : `const extra = ""`
  return `
import { existsSync, writeFileSync } from "node:fs"
import { join } from "node:path"
${fresh}
${dump}
${secrets}
let text = ""
const draw = () => process.stdout.write("\\x1b[2J\\x1b[H" + banner + "|INPUT:" + text + (extra ? "\\n" + extra : ""))
process.stdin.setRawMode(true)
process.stdin.resume()
process.stdin.on("data", (chunk) => {
  text += chunk.toString("utf8").replace(/[\\x00-\\x1f]/g, "")
  draw()
})
process.on("SIGINT", () => process.exit(0))
process.on("SIGWINCH", draw)
draw()
setInterval(() => {}, 1000)
`
}

function events(recording: SessionRecording, kind: SessionEvent["kind"]) {
  return recording.events.filter((event) => event.kind === kind)
}

function parseJson(file: string): unknown {
  return JSON.parse(readFileSync(file, "utf8"))
}

describe("PTY interaction and replay driver", () => {
  test("runs a clean profile twice with no build tools, then replays final visible cells", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-pty-test-"))
    const source = app({ fresh: true })
    const env = { PATH: join(root, "no-build-tools") }
    try {
      const digest = await sha256(bun)
      const target = { os: process.platform as "darwin" | "linux" | "win32", arch: process.arch as "arm64" | "x64" }
      const first = await runSession({
        binary: bun,
        args: ["-e", source],
        target,
        expectedSha256: digest,
        flow: "tui.input",
        env,
      })
      const second = await runSession({
        binary: bun,
        args: ["-e", source],
        target,
        expectedSha256: digest,
        flow: "tui.input",
        env,
      })

      expect(first.profile).not.toBe(second.profile)
      expect(existsSync(first.profile)).toBe(false)
      expect(existsSync(second.profile)).toBe(false)
      expect(first.cleaned).toBe(true)
      expect(second.cleaned).toBe(true)
      expect(first.recording.final.cells).toEqual(second.recording.final.cells)
      expect(first.recording.final.text).toContain("FRESH:yes|INPUT:alphabeta")
      expect(first.recording.final.cols).toBe(88)
      expect(first.recording.final.rows).toBe(28)
      expect(first.recording.cleanup.profileRemoved).toBe(true)
      expect(first.recording.binary).toEqual({ sha256: digest, target })

      const resizes = events(first.recording, "resize")
      expect(resizes).toEqual([
        expect.objectContaining({ kind: "resize", cols: 88, rows: 28 }),
      ])
      const frames = events(first.recording, "frame")
      expect(frames.some((event) => event.kind === "frame" && event.text.includes("INPUT:"))).toBe(true)
      expect(frames.every((event) => event.kind === "frame" && !event.text.includes("\\x1b"))).toBe(true)
      const timings = events(first.recording, "timing")
      expect(timings.some((event) => event.kind === "timing" && event.name === "spawn")).toBe(true)
      expect(timings.some((event) => event.kind === "timing" && event.name === "cleanup")).toBe(true)

      const replay = await replaySession(first.recording, {
        binary: bun,
        args: ["-e", source],
        expectedSha256: digest,
        target,
        env,
      })
      expect(replay.matched).toBe(true)
      expect(replay.actual.cells).toEqual(first.recording.final.cells)

      const mismatch = structuredClone(first.recording)
      mismatch.final.cells[0] = `${mismatch.final.cells[0]} changed`
      const failed = await replaySession(mismatch, { binary: bun, args: ["-e", source], expectedSha256: digest, env })
      expect(failed.matched).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 30_000)

  test("isolates HOME, XDG and daemon state from inherited terminal secrets", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-pty-env-"))
    const dump = join(root, "env.json")
    const source = app({ dump })
    registerFlow({
      id: "test.env",
      steps: [
        { kind: "wait", until: { contains: "BANNER" } },
        { kind: "signal", signal: "SIGINT" },
        { kind: "exit" },
      ],
    })
    const names = [
      "KILO_API_KEY",
      "OPENAI_API_KEY",
      "GITHUB_TOKEN",
      "SSH_AUTH_SOCK",
      "KILO_SERVER_URL",
      "KILO_DAEMON_SOCKET",
      "KILO_SERVER_PASSWORD",
      "TMUX",
      "STY",
      "TERM_PROGRAM",
      "ITERM_SESSION_ID",
    ] as const
    const previous = new Map(names.map((name) => [name, process.env[name]]))
    const previousData = process.env.XDG_DATA_HOME
    process.env.XDG_DATA_HOME = join(root, "parent-data")
    for (const name of names) process.env[name] = `secret-${name.toLowerCase()}`
    try {
      const result = await runSession({ binary: bun, args: ["-e", source], flow: "test.env" })
      const env = parseJson(dump) as Record<string, string>
      for (const name of names) expect(env[name]).toBeUndefined()
      expect(env.KILO_NO_DAEMON).toBe("1")
      expect(env.KILO_TEST_HOME).toBe(result.profile)
      expect(env.HOME).toBe(result.profile)
      expect(env.USERPROFILE).toBe(result.profile)
      expect(env.XDG_DATA_HOME).toBe(join(result.profile, ".local", "share"))
      expect(env.XDG_CONFIG_HOME).toBe(join(result.profile, ".config"))
      expect(env.XDG_STATE_HOME).toBe(join(result.profile, ".local", "state"))
      expect(env.XDG_CACHE_HOME).toBe(join(result.profile, ".cache"))
      expect(env.XDG_DATA_HOME).not.toBe(join(root, "parent-data"))
      expect(env.TERM).toBe("xterm-256color")
      expect(existsSync(result.profile)).toBe(false)
    } finally {
      for (const [name, value] of previous) {
        if (value == null) delete process.env[name]
        else process.env[name] = value
      }
      if (previousData == null) delete process.env.XDG_DATA_HOME
      else process.env.XDG_DATA_HOME = previousData
      rmSync(root, { recursive: true, force: true })
    }
  }, 30_000)

  test("sanitizes frame events, final cells and recordings", async () => {
    const source = app({ secrets: true })
    registerFlow({
      id: "test.secret",
      steps: [
        { kind: "wait", until: { contains: "BANNER" } },
        { kind: "signal", signal: "SIGINT" },
        { kind: "exit" },
      ],
    })
    const result = await runSession({
      binary: bun,
      args: ["-e", source],
      flow: "test.secret",
      secrets: ["topsecretvalue"],
    })
    const serialized = JSON.stringify(result.recording)
    expect(serialized).not.toContain("sk-live-abcdef1234567890")
    expect(serialized).not.toContain("topsecretvalue")
    expect(serialized).not.toContain("sk-live-title-secret")
    expect(serialized).toContain("[redacted]")
    for (const frame of events(result.recording, "frame")) {
      if (frame.kind !== "frame") continue
      expect(frame.text).not.toContain("sk-live-")
      expect(frame.text).not.toContain("topsecretvalue")
      expect(frame.text).not.toMatch(/\x1b/)
    }
    expect(result.recording.final.text).toContain("TOKEN: [redacted]")
    expect(result.recording.final.text).toContain("CUSTOM: [redacted]")
    expect(result.recording.final.cells.join("\n")).not.toContain("sk-live-")
    expect(sanitizeText("Bearer sk-live-abcdef1234567890")).toBe("[redacted]")
  }, 30_000)

  test("removes the temporary profile and terminates the entire PTY tree on SIGINT and SIGTERM", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-pty-signal-"))
    const marker = join(root, "pids.json")
    const home = join(root, "tmp")
    mkdirSync(home)
    const flowFile = join(root, "flow.json")
    writeFileSync(
      flowFile,
      JSON.stringify({
        id: "test.hang",
        steps: [{ kind: "wait", until: { contains: "never" }, timeoutMs: 60_000 }],
      }),
    )
    const source = `
import { writeFileSync } from "node:fs"
const child = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"])
writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ pid: process.pid, child: child.pid }))
process.stdout.write("READY")
setInterval(() => {}, 1000)
`
    try {
      for (const signal of ["SIGINT", "SIGTERM"] as const) {
        rmSync(marker, { force: true })
        const child = Bun.spawn(
          [bun, driver, "--binary", bun, "--flow-file", flowFile, "--", "-e", source],
          {
            env: { ...process.env, TMPDIR: home, TMP: home, TEMP: home },
            stdout: "ignore",
            stderr: "pipe",
          },
        )
        try {
          const ready = await waitFor(() => existsSync(marker), 15_000)
          expect(ready).toBe(true)
          const pids = parseJson(marker) as { pid: number; child: number }
          child.kill(signal)
          const code = await waitForExit(child, 10_000)
          expect(code).toBe(130)
          expect(await waitFor(() => !alive(pids.pid), 5_000)).toBe(true)
          expect(await waitFor(() => !alive(pids.child), 5_000)).toBe(true)
          expect(readdirSync(home).filter((name) => name.startsWith("kilo-pty-session-"))).toEqual([])
        } finally {
          if (child.exitCode == null) child.kill("SIGKILL")
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 45_000)

  test("rejects missing, mismatched and incomplete prebuilt artifacts before spawning", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-pty-reject-"))
    try {
      await expect(
        runSession({ binary: join(root, "missing"), flow: "tui.input" }),
      ).rejects.toMatchObject({ name: "PrebuiltError", code: "missing" })
      const other = process.platform === "linux" ? "darwin" : "linux"
      await expect(
        runSession({
          binary: bun,
          flow: "tui.input",
          target: { os: other, arch: process.arch as "arm64" | "x64" },
        }),
      ).rejects.toMatchObject({ code: "target" })
      await expect(
        runSession({ binary: bun, flow: "tui.input", expectedSha256: "0".repeat(64) }),
      ).rejects.toMatchObject({ code: "digest" })
      await expect(
        runSession({ binary: bun, flow: "tui.input", distribution: true }),
      ).rejects.toMatchObject({ code: "distribution" })
      await expect(runSession({ binary: bun, flow: "missing.flow" })).rejects.toBeInstanceOf(SessionFlowError)
      expect(() => resolveFlow("missing.flow")).toThrow("Unknown session flow")
      expect(() => registerFlow({ id: "bad", steps: [{ kind: "bogus" }] })).toThrow(SessionFlowError)
      expect(() => registerFlow({ id: "tui.input", steps: [{ kind: "type", text: "x" }] })).toThrow(
        "already registered",
      )
      expect(flowIds()).toContain("tui.input")

      const recording = {
        schemaVersion: 1,
        flow: "tui.input",
        binary: {
          sha256: "0".repeat(64),
          target: { os: process.platform, arch: process.arch },
        },
        initial: { cols: 10, rows: 10 },
        events: [],
        final: {
          cols: 10,
          rows: 10,
          cursor: { x: 0, y: 0 },
          text: "",
          cells: [],
          digest: "0".repeat(64),
        },
        exit: { code: 0, signal: null },
        cleanup: { profileRemoved: true },
      }
      await expect(replaySession(recording, { binary: bun })).rejects.toMatchObject({ code: "digest" })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("validates CLI flags and isolated env overrides", () => {
    expect(parseCli(["--help"]).help).toBe(true)
    expect(parseCli(["--binary", "kilo", "--flow", "tui.input", "--cols=80", "--rows=24", "--", "-x"]))
      .toMatchObject({ binary: "kilo", flow: "tui.input", cols: 80, rows: 24, args: ["-x"] })
    expect(() => parseCli(["--binary", "kilo"])).toThrow("Missing --flow")
    expect(() => parseCli(["--flow", "tui.input"])).toThrow("Missing --binary")
    expect(() => parseCli(["--binary", "kilo", "--flow", "tui.input", "--target", "nope"])).toThrow()
    expect(() => parseCli(["--binary", "kilo", "--flow", "tui.input", "--expected-sha256", "bad"])).toThrow()
    expect(() => parseCli(["--binary", "kilo", "--flow", "tui.input", "--cols", "0"])).toThrow("--cols")
    expect(() => parseCli(["--binary", "kilo", "--flow", "tui.input", "--bogus"])).toThrow("Unknown option")
    const profile = {
      root: "/tmp/profile",
      project: "/tmp/profile/project",
      config: "/tmp/profile/.config",
      data: "/tmp/profile/.local/share",
      state: "/tmp/profile/.local/state",
      cache: "/tmp/profile/.cache",
      tmp: "/tmp/profile/tmp",
    }
    expect(isolatedEnv(profile).KILO_NO_DAEMON).toBe("1")
    expect(() => isolatedEnv(profile, { HOME: "/tmp/other" })).toThrow("Cannot override")
    expect(() => isolatedEnv(profile, { KILO_NO_DAEMON: "0" })).toThrow("Cannot override")
    expect(isolatedEnv(profile, { KILO_PURE: "0" }).KILO_PURE).toBe("0")
  })

  test("rejects invalid CLI prebuilt inputs with exit code 2", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-pty-cli-"))
    try {
      const code = await driverMain(["--binary", join(root, "missing"), "--flow", "tui.input"])
      expect(code).toBe(2)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("CLI emits JSONL events, writes recordings and returns replay match/mismatch exit codes", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-pty-cli-run-"))
    const source = app()
    const recordingFile = join(root, "recording.json")
    const eventsFile = join(root, "events.jsonl")
    const replayFile = join(root, "replay.json")
    const failedFile = join(root, "failed.json")
    const mismatchFile = join(root, "mismatch.json")
    try {
      const run = Bun.spawn(
        [
          bun,
          driver,
          "--binary",
          bun,
          "--flow",
          "tui.input",
          "--out",
          recordingFile,
          "--events",
          eventsFile,
          "--",
          "-e",
          source,
        ],
        { stdout: "ignore", stderr: "pipe" },
      )
      expect(await run.exited).toBe(0)
      const recording = parseJson(recordingFile) as SessionRecording
      const lines = readFileSync(eventsFile, "utf8").trim().split("\n").map((line) => JSON.parse(line) as SessionEvent)
      expect(lines.length).toBe(recording.events.length)
      expect(lines.map((event) => event.kind)).toEqual(recording.events.map((event) => event.kind))

      const replay = Bun.spawn(
        [bun, driver, "--binary", bun, "--replay", recordingFile, "--out", replayFile, "--", "-e", source],
        { stdout: "ignore", stderr: "pipe" },
      )
      expect(await replay.exited).toBe(0)
      expect((parseJson(replayFile) as { matched: boolean }).matched).toBe(true)

      const mismatch = structuredClone(recording)
      mismatch.final.cells[0] = `${mismatch.final.cells[0]} changed`
      writeFileSync(mismatchFile, JSON.stringify(mismatch))
      const failed = Bun.spawn(
        [bun, driver, "--binary", bun, "--replay", mismatchFile, "--out", failedFile, "--", "-e", source],
        { stdout: "ignore", stderr: "pipe" },
      )
      expect(await failed.exited).toBe(1)
      expect((parseJson(failedFile) as { matched: boolean }).matched).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 45_000)
})

function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitFor(predicate: () => boolean, timeout: number) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (predicate()) return true
    await Bun.sleep(50)
  }
  return predicate()
}

async function waitForExit(proc: { exited: Promise<number | null> }, timeout: number) {
  return await Promise.race([
    proc.exited,
    new Promise<never>((_, reject) => {
      const timer = setTimeout(() => reject(new Error(`process did not exit within ${timeout}ms`)), timeout)
      void proc.exited.finally(() => clearTimeout(timer))
    }),
  ])
}
