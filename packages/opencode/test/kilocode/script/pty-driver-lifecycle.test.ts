import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { sha256 } from "../../../script/kilocode/managed-policy/prebuilt"
import {
  emailCodeFromCommand,
  flowIds,
  parseCli,
  productionProfileEnv,
  resolveFlow,
  runBinary,
  runSession,
  SessionError,
  startLifecycleDaemon,
  stopLifecycleDaemon,
} from "../../../script/kilocode/managed-policy/pty-driver"

const DRIVER = join(import.meta.dir, "../../../script/kilocode/managed-policy/pty-driver.ts")

const CONNECTION = {
  version: 1 as const,
  instanceId: "iso-1",
  origins: {
    web: "http://localhost:3100",
    aiGateway: "http://localhost:3110",
    uts: "http://localhost:3200",
    eventService: "http://localhost:3209",
    sessionIngest: "http://localhost:3221",
  },
  deviations: ["loopback-endpoints-only"],
}

const PROFILE = {
  root: "/tmp/kilo-profile-root",
  project: "/tmp/kilo-profile-root/project",
  config: "/tmp/kilo-profile-root/.config",
  data: "/tmp/kilo-profile-root/.local/share",
  state: "/tmp/kilo-profile-root/.local/state",
  cache: "/tmp/kilo-profile-root/.cache",
  tmp: "/tmp/kilo-profile-root/tmp",
}

const LIFECYCLE_FLAGS = [
  "--binary",
  "kilo",
  "--flow",
  "tui.lifecycle",
  "--distribution",
  "--connection",
  "connection.json",
  "--email",
  "tui@example.test",
  "--email-code-command",
  "print-code",
  "--evidence",
  "evidence.json",
]

describe("tui.lifecycle registered flow", () => {
  test("is registered with lifecycle steps", () => {
    expect(flowIds()).toContain("tui.lifecycle")
    const flow = resolveFlow("tui.lifecycle")
    expect(flow.steps.some((step) => step.kind === "mark")).toBe(true)
    expect(flow.steps.some((step) => step.kind === "uts-device-sign-in")).toBe(true)
    expect(
      flow.steps.some((step) => step.kind === "wait" && typeof step.until === "object" && "matches" in step.until),
    ).toBe(true)
    expect(flow.steps.some((step) => step.kind === "resize")).toBe(true)
    const marks = flow.steps.flatMap((step) => (step.kind === "mark" ? [step.name] : []))
    expect(marks).toEqual([
      "daemon-attached",
      "signed-in",
      "onboarded",
      "model-configured",
      "turn-completed",
      "resized",
      "cancelled",
    ])
  })

  test("requires lifecycle CLI options only for tui.lifecycle", () => {
    const without = (flag: string) => {
      const index = LIFECYCLE_FLAGS.indexOf(flag)
      const next = LIFECYCLE_FLAGS[index + 1]?.startsWith("--") ? 0 : 1
      return LIFECYCLE_FLAGS.filter((_, position) => position !== index && position !== index + next)
    }
    const parsed = parseCli(LIFECYCLE_FLAGS)
    expect(parsed).toMatchObject({
      flow: "tui.lifecycle",
      distribution: true,
      connection: "connection.json",
      email: "tui@example.test",
      emailCodeCommand: "print-code",
      evidence: "evidence.json",
    })
    expect(() => parseCli(without("--distribution"))).toThrow(/--distribution/)
    expect(() => parseCli(without("--connection"))).toThrow(/--connection/)
    expect(() => parseCli(without("--email-code-command"))).toThrow(/--email-code-command/)
    expect(() => parseCli(without("--evidence"))).toThrow(/--evidence/)
    expect(() => parseCli(["--binary", "kilo", "--flow", "tui.input", "--connection", "connection.json"])).toThrow(
      /only valid with --flow tui.lifecycle/,
    )
    expect(() => parseCli(["--binary", "kilo", "--flow", "tui.input", "--evidence", "evidence.json"])).toThrow(
      /only valid with --flow tui.lifecycle/,
    )
  })

  test("refuses to run the lifecycle flow without lifecycle options", async () => {
    await expect(runSession({ binary: process.execPath, flow: "tui.lifecycle" })).rejects.toBeInstanceOf(SessionError)
    await expect(
      runSession({
        binary: process.execPath,
        flow: "tui.input",
        lifecycle: {
          connection: CONNECTION,
          email: "tui@example.test",
          getCode: async () => "123456",
        },
      }),
    ).rejects.toBeInstanceOf(SessionError)
    await expect(
      runSession({
        binary: process.execPath,
        flow: "tui.lifecycle",
        lifecycle: {
          connection: CONNECTION,
          email: "tui@example.test",
          getCode: async () => "123456",
        },
        env: { KILO_TEST_HOME: "/tmp/leak" },
      }),
    ).rejects.toThrow(/Test-only or fixture environment/)
  })
})

describe("lifecycle production environment", () => {
  test("contains only production-profile keys and documented endpoints", () => {
    const env = productionProfileEnv(PROFILE, {
      KILO_CLI_UTS_ENVIRONMENT: "development",
      KILO_CLI_UTS_DEV_ISSUER: CONNECTION.origins.uts,
      KILO_CLI_UTS_DEV_PROFILE: `${CONNECTION.origins.web}/api/profile`,
      KILO_CLI_UTS_DEV_GATEWAY: `${CONNECTION.origins.aiGateway}/api/v1`,
      KILO_API_URL: CONNECTION.origins.web,
      KILO_EVENT_SERVICE_URL: CONNECTION.origins.eventService,
      KILO_SESSION_INGEST_URL: CONNECTION.origins.sessionIngest,
    })
    expect(env.HOME).toBe(PROFILE.root)
    expect(env.XDG_STATE_HOME).toBe(PROFILE.state)
    expect(env.KILO_CLI_UTS_ENVIRONMENT).toBe("development")
    expect(env.KILO_CLI_UTS_DEV_ISSUER).toBe(CONNECTION.origins.uts)
    expect(env.KILO_SESSION_INGEST_URL).toBe(CONNECTION.origins.sessionIngest)
    for (const key of [
      "KILO_NO_DAEMON",
      "KILO_TEST_HOME",
      "KILO_E2E_LLM_URL",
      "KILO_AUTH_CONTENT",
      "KILO_CONFIG_CONTENT",
      "KILO_DISABLE_MODELS_FETCH",
      "KILO_PURE",
      "KILO_DISABLE_PROJECT_CONFIG",
      "KILO_DISABLE_DEFAULT_PLUGINS",
      "KILO_TEST_DAEMON_STATE_DIR",
    ]) {
      expect(env[key], key).toBeUndefined()
    }
  })

  test("rejects prohibited endpoint keys", () => {
    expect(() => productionProfileEnv(PROFILE, { KILO_NO_DAEMON: "1" })).toThrow(SessionError)
    expect(() => productionProfileEnv(PROFILE, { KILO_TEST_HOME: "/tmp/x" })).toThrow(SessionError)
  })
})

function profile(root: string) {
  return {
    root,
    project: join(root, "project"),
    config: join(root, "config"),
    data: join(root, "data"),
    state: join(root, "state"),
    cache: join(root, "cache"),
    tmp: join(root, "tmp"),
  }
}

function env() {
  return Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  )
}

function daemonStub(log: string) {
  return `
import { appendFileSync } from "node:fs"
const args = process.argv.slice(2)
appendFileSync(${JSON.stringify(log)}, args.join(" ") + "\\n")
if (args[0] === "start") {
  console.log(JSON.stringify({ running: true, reused: false, health: { healthy: true }, state: { url: "http://127.0.0.1:4097", pid: process.pid } }))
} else if (args[0] === "stop") {
  console.log(JSON.stringify({ stopped: true }))
} else if (args[0] === "status") {
  console.log(JSON.stringify({ running: false }))
}
`
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function shellCommand(file: string): string {
  if (process.platform !== "win32") {
    return `'${process.execPath.replaceAll("'", "'\\''")}' '${file.replaceAll("'", "'\\''")}'`
  }
  const wrapper = `${file}.cmd`
  writeFileSync(join(process.cwd(), wrapper), `@echo off\r\n"${process.execPath}" "%~dp0${file}"\r\n`)
  return wrapper
}

describe("lifecycle daemon helpers", () => {
  test("stops a daemon if startup fails after the daemon has started", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-daemon-start-"))
    const paths = profile(root)
    const log = join(root, "daemon.log")
    try {
      mkdirSync(paths.project, { recursive: true })
      mkdirSync(paths.state, { recursive: true })
      writeFileSync(join(paths.project, "daemon"), daemonStub(log))
      await expect(
        startLifecycleDaemon({ binary: process.execPath, env: env(), cwd: paths.project, profile: paths }),
      ).rejects.toThrow(/state file is missing/)
      expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["start --json", "stop --json"])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("still runs daemon stop when the pre-stop session query fails", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-daemon-stop-"))
    const paths = profile(root)
    const log = join(root, "daemon.log")
    try {
      mkdirSync(paths.project, { recursive: true })
      mkdirSync(paths.state, { recursive: true })
      writeFileSync(join(paths.project, "daemon"), daemonStub(log))
      const daemon = {
        started: true,
        reused: false,
        healthy: true,
        url: "http://127.0.0.1:4097",
        pid: 1234,
        sessionsBefore: 0,
        sessionsAfter: 0,
        attached: false,
        stopped: false,
        runningAfterStop: false,
      }
      await expect(
        stopLifecycleDaemon({ binary: process.execPath, env: env(), cwd: paths.project, profile: paths, daemon }),
      ).rejects.toThrow(/state file is missing/)
      expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["stop --json", "status --json"])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("lifecycle command helpers", () => {
  test("replays a tui.lifecycle recording only with lifecycle options in the CLI", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-lifecycle-replay-"))
    const recording = join(root, "recording.json")
    try {
      const digest = await sha256(process.execPath)
      writeFileSync(
        recording,
        JSON.stringify({
          schemaVersion: 1,
          flow: "tui.lifecycle",
          binary: { sha256: digest, target: { os: process.platform, arch: process.arch } },
          initial: { cols: 100, rows: 40 },
          events: [],
          final: {
            cols: 100,
            rows: 40,
            cursor: { x: 0, y: 0 },
            text: "",
            cells: [],
            digest: "0".repeat(64),
          },
          exit: { code: null, signal: null },
          cleanup: { profileRemoved: true },
        }),
      )
      const child = Bun.spawn([process.execPath, DRIVER, "--binary", process.execPath, "--replay", recording], {
        stdout: "ignore",
        stderr: "pipe",
      })
      const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()])
      expect(code).toBe(2)
      expect(stderr).toContain("--connection")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("replay forwards lifecycle options to runSession after CLI validation", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-lifecycle-replay-forward-"))
    const recording = join(root, "recording.json")
    const connection = join(root, "connection.json")
    try {
      const digest = await sha256(process.execPath)
      writeFileSync(
        recording,
        JSON.stringify({
          schemaVersion: 1,
          flow: "tui.lifecycle",
          binary: { sha256: digest, target: { os: process.platform, arch: process.arch } },
          initial: { cols: 100, rows: 40 },
          events: [],
          final: {
            cols: 100,
            rows: 40,
            cursor: { x: 0, y: 0 },
            text: "",
            cells: [],
            digest: "0".repeat(64),
          },
          exit: { code: null, signal: null },
          cleanup: { profileRemoved: true },
        }),
      )
      writeFileSync(
        connection,
        JSON.stringify({
          version: 1,
          instanceId: "iso-1",
          origins: {
            web: "http://localhost:39999",
            aiGateway: "http://localhost:39998",
            uts: "http://localhost:39997",
            eventService: "http://localhost:39996",
            sessionIngest: "http://localhost:39995",
          },
          deviations: ["loopback-endpoints-only"],
        }),
      )
      const child = Bun.spawn(
        [
          process.execPath,
          DRIVER,
          "--binary",
          process.execPath,
          "--flow",
          "tui.lifecycle",
          "--replay",
          recording,
          "--connection",
          connection,
          "--email",
          "tui@example.test",
          "--email-code-command",
          "printf 448822",
        ],
        { stdout: "ignore", stderr: "pipe" },
      )
      const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()])
      expect(code).toBe(1)
      expect(stderr).toContain("Lifecycle daemon start failed")
      expect(stderr).not.toContain("requires lifecycle options")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 20_000)

  test("runBinary timeout escalates to SIGKILL, closes inherited streams, and rejects", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-run-binary-timeout-"))
    try {
      const script = `
const { spawn } = require("node:child_process")
spawn(process.execPath, ["-e", "setTimeout(() => process.exit(0), 3000)"], { stdio: "inherit" })
process.on("SIGTERM", () => {})
process.stdout.write("started\\n")
setInterval(() => {}, 1000)
`
      const started = performance.now()
      await expect(
        runBinary(process.execPath, ["-e", script], { cwd: root, env: env(), timeoutMs: 200 }),
      ).rejects.toThrow(/timed out after 200ms/)
      expect(performance.now() - started).toBeLessThan(2_000)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 10_000)

  test("email code command drains stderr before reading stdout", async () => {
    const name = `.kilo-email-drain-${process.pid}-${Date.now()}.js`
    const file = join(process.cwd(), name)
    writeFileSync(file, `process.stderr.write("x".repeat(200000)); process.stdout.write("123456\\n")`)
    try {
      await expect(
        emailCodeFromCommand(shellCommand(name), "tui@example.test", new AbortController().signal),
      ).resolves.toBe("123456")
    } finally {
      rmSync(file, { force: true })
      rmSync(`${file}.cmd`, { force: true })
    }
  }, 10_000)

  test("email code command abort terminates its process tree", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-email-abort-"))
    const pidFile = join(root, "pid")
    const name = `.kilo-email-abort-${process.pid}-${Date.now()}.js`
    const file = join(process.cwd(), name)
    try {
      writeFileSync(
        file,
        `const { writeFileSync } = require("node:fs")\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid))\nprocess.on("SIGTERM", () => {})\nsetInterval(() => {}, 1000)\n`,
      )
      const controller = new AbortController()
      const pending = emailCodeFromCommand(shellCommand(name), "tui@example.test", controller.signal)
      const deadline = Date.now() + 5_000
      while (!existsSync(pidFile) && Date.now() < deadline) await Bun.sleep(20)
      expect(existsSync(pidFile)).toBe(true)
      const pid = Number(readFileSync(pidFile, "utf8"))
      expect(alive(pid)).toBe(true)
      controller.abort(new Error("cancelled"))
      await expect(pending).rejects.toThrow(/cancelled/)
      const exitDeadline = Date.now() + 2_000
      while (alive(pid) && Date.now() < exitDeadline) await Bun.sleep(20)
      expect(alive(pid)).toBe(false)
    } finally {
      rmSync(file, { force: true })
      rmSync(`${file}.cmd`, { force: true })
      rmSync(root, { recursive: true, force: true })
    }
  }, 10_000)
})
