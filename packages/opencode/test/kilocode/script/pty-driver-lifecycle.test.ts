import { describe, expect, test } from "bun:test"
import {
  flowIds,
  parseCli,
  productionProfileEnv,
  resolveFlow,
  runSession,
  SessionError,
} from "../../../script/kilocode/managed-policy/pty-driver"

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
